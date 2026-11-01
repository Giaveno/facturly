import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import {
  auditLog,
  batches,
  clients,
  comprobantes,
  invoices,
  ocrRows,
  photos,
} from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { saveCorrections } from "./corrections";
import { deleteReceiptRow } from "./delete";
import { listReviewInvoices } from "./read-model";
import { listReviewPage } from "./pagination";
import { parseReviewQuery } from "./query";

describe("listReviewInvoices — materializes invoices for the review page", () => {
  let db: Db;
  let close: () => Promise<void>;
  let clientId: string;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    const [client] = await db
      .insert(clients)
      .values({ cuit: "20123456786", razonSocial: "EMISOR S.A.", ptoVta: 1, condicionIva: "ri" })
      .returning();
    clientId = client!.id;
  });

  beforeEach(async () => {
    await db.delete(comprobantes);
    await db.delete(auditLog);
    await db.delete(invoices);
    await db.delete(ocrRows);
    await db.delete(photos);
    await db.delete(batches);
  });

  afterAll(async () => {
    await close();
  });

  async function seedRow(
    status: "CONFIDENT" | "BLOCKED" | "CORRECTED",
    cuit: string | null,
  ) {
    const [batch] = await db.insert(batches).values({ clientId }).returning();
    const [photo] = await db.insert(photos).values({ batchId: batch!.id, storageKey: "k.jpg" }).returning();
    const [row] = await db
      .insert(ocrRows)
      .values({recipientMode:"identified",taxRate:21,
        photoId: photo!.id,
        fields: { name: "PAGADOR S.A.", amount: 100000, date: "2026-09-22" },
        confidence: { name: 0.9, amount: 0.9 },
        cuit,
        status,
      })
      .returning();
    return row!.id;
  }

  it.each([["aprobado","EMITTED"],["incierto","EMIT_ERROR"],["rechazado","EMIT_FAILED"],["pendiente","EMITTING"]] as const)("projects canonical %s into %s without mutating approval or original data",async(estado,expected)=>{
    const rowId=await seedRow("CONFIDENT","30710145764");
    const [initial]=await listReviewInvoices(db);
    await db.update(invoices).set({status:"APPROVED"}).where(eq(invoices.id,initial!.invoiceId));
    const {reviewIdempotencyKey}=await import("@/lib/emission/review-emission-service");
    await db.insert(comprobantes).values({empresaId:clientId,ambiente:"homologacion",emisorCuit:"20123456786",emisorCondicionIva:"ri",cbteTipo:1,ptoVta:1,docTipo:99,docNro:"0",condicionIvaReceptor:5,fecha:"2026-09-22",importeNetoCentavos:100000,importeIvaCentavos:21000,importeExentoCentavos:0,importeTributosCentavos:0,importeTotalCentavos:121000,idempotencyKey:reviewIdempotencyKey(initial!.invoiceId),estado,cbteNro:1,caeVto:"2026-10-02",cae:estado==="aprobado"?"70000000000001":null});
    const before={invoices:await db.select().from(invoices),rows:await db.select().from(ocrRows),photos:await db.select().from(photos),audits:await db.select().from(auditLog)};
    const [result]=await listReviewInvoices(db);
    expect(result).toMatchObject({rowId,invoiceId:initial!.invoiceId,invoiceStatus:expected,fields:initial!.fields});
    const paged = await listReviewPage(db, parseReviewQuery({ ticket: rowId }));
    expect(paged.rows).toHaveLength(1);
    expect(paged.rows[0]).toEqual({ ...result, possibleDuplicate: false, ocrScheduling: "unscheduled" });
    expect(paged.counts[paged.query.status]).toBe(1);
    expect({invoices:await db.select().from(invoices),rows:await db.select().from(ocrRows),photos:await db.select().from(photos),audits:await db.select().from(auditLog)}).toEqual(before);
  });

  it("materializes an invoice per row and exposes invoiceId + invoiceStatus", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const rows = await listReviewInvoices(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rowId).toBe(rowId);
    expect(rows[0]!.invoiceId).toBeDefined();
    expect(rows[0]!.invoiceStatus).toBe("PENDING"); // CONFIDENT → PENDING
  });

  it("flags a row with no valid CUIT (needs payer resolution)", async () => {
    await seedRow("CONFIDENT", null);
    const rows = await listReviewInvoices(db);
    expect(rows[0]!.flagged).toBe(true);
    expect(rows[0]!.blocked).toBe(false);
  });

  it("does NOT flag a row with a valid CUIT", async () => {
    await seedRow("CONFIDENT", "30710145764");
    const rows = await listReviewInvoices(db);
    expect(rows[0]!.flagged).toBe(false);
  });

  it("a BLOCKED row keeps its invoice PENDING and blocked=true", async () => {
    await seedRow("BLOCKED", "30710145764");
    const rows = await listReviewInvoices(db);
    expect(rows[0]!.blocked).toBe(true);
    expect(rows[0]!.invoiceStatus).toBe("PENDING");
  });

  it("a CORRECTED row materializes a PENDING invoice (awaiting confirmation)", async () => {
    await seedRow("CORRECTED", "30710145764");
    const rows = await listReviewInvoices(db);
    expect(rows[0]!.invoiceStatus).toBe("PENDING");
  });

  it("surfaces a registry-resolved CUIT as not-flagged with its source", async () => {
    const [batch] = await db.insert(batches).values({ clientId }).returning();
    const [photo] = await db
      .insert(photos)
      .values({ batchId: batch!.id, storageKey: "k.jpg" })
      .returning();
    await db.insert(ocrRows).values({recipientMode:"identified",taxRate:21,
      photoId: photo!.id,
      fields: { name: "PAGADOR S.A.", amount: 100000, date: "2026-09-22" },
      confidence: { name: 0.9, amount: 0.9 },
      cuit: "30710145764",
      cuitSource: "registry",
      status: "CONFIDENT",
    });

    const rows = await listReviewInvoices(db);
    expect(rows[0]!.cuitSource).toBe("registry");
    expect(rows[0]!.flagged).toBe(false);
    expect(rows[0]!.blocked).toBe(false);
  });

  it("re-syncs an existing invoice when the row transitions to CORRECTED", async () => {
    const rowId = await seedRow("BLOCKED", "30710145764");
    await listReviewInvoices(db); // materializes a PENDING invoice
    await db.update(ocrRows).set({ status: "CORRECTED" }).where(eq(ocrRows.id, rowId));

    const rows = await listReviewInvoices(db);
    expect(rows[0]!.invoiceStatus).toBe("PENDING");
    // No duplicate invoice was created.
    const all = await db.select().from(invoices);
    expect(all).toHaveLength(1);
  });

  it("a second listing does NOT change any invoice status (idempotent re-read)", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    await listReviewInvoices(db); // materializes a PENDING invoice
    const [before] = await db.select().from(invoices).where(eq(invoices.ocrRowId, rowId));

    await listReviewInvoices(db); // second listing

    const [after] = await db.select().from(invoices).where(eq(invoices.ocrRowId, rowId));
    expect(after!.status).toBe(before!.status);
  });

  it("listing after an invoice is EMITTED leaves it EMITTED (no regression, C2)", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764");
    await listReviewInvoices(db); // materializes REVIEWED
    await db.update(invoices).set({ status: "EMITTED" }).where(eq(invoices.ocrRowId, rowId));

    const rows = await listReviewInvoices(db); // MUST NOT rewind EMITTED → REVIEWED
    expect(rows[0]!.invoiceStatus).toBe("EMITTED");
    const [inv] = await db.select().from(invoices).where(eq(invoices.ocrRowId, rowId));
    expect(inv!.status).toBe("EMITTED");
  });
 it("exposes real issuer identity, original OCR confidence and manual correction provenance",async()=>{
  const id=await seedRow("BLOCKED",null);
  await saveCorrections(db,id,{recipientMode:"identified",taxRate:21,name:"Corrected payer",cuit:"30710145764",date:"2026-10-27",amount:200000});
  const [row]=await listReviewInvoices(db);expect(row!.issuerCuit).toBe("20123456786");expect(row!.ptoVta).toBe(1);expect(row!.confidence).toEqual({name:0.9,amount:0.9});expect(row!.manualFields).toEqual(expect.arrayContaining(["name","amount","date","cuit"]));expect(row!.invoiceStatus).toBe("PENDING");
 });

 it("skips a row deleted between list fetch and invoice materialization",async()=>{
  const deletedId=await seedRow("CONFIDENT","30710145764");const survivingId=await seedRow("CONFIDENT","30710145764");let first=true;
  const interleaved=new Proxy(db,{get(target,key){
   if(key==="transaction") return async (operation:(tx:Db)=>Promise<unknown>)=>{
    if(first){first=false;await deleteReceiptRow(db,{put:async()=>{},get:async()=>new Uint8Array(),delete:async()=>{}},deletedId);}
    return db.transaction(tx=>operation(tx as unknown as Db));
   };
   const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
  }});
  const result=await listReviewInvoices(interleaved);expect(result.map(r=>r.rowId)).toEqual([survivingId]);
  expect(await db.select().from(invoices).where(eq(invoices.ocrRowId,deletedId))).toHaveLength(0);
 });

});
