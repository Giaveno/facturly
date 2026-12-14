import { describe, expect, it } from "vitest";
import { parseFiscalProfile } from "./fiscal-profile";

const target = "30710145764";
const envelope = (sections: string) => `<Envelope><Body><getPersona_v2Response><personaReturn><datosGenerales><idPersona>${target}</idPersona><razonSocial>TEST SA</razonSocial></datosGenerales>${sections}</personaReturn></getPersona_v2Response></Body></Envelope>`;
const category = (description: string, period = "202408", id = "11") => `<categoriaMonotributo><idCategoria>${id}</idCategoria><descripcionCategoria>${description}</descripcionCategoria><periodo>${period}</periodo></categoriaMonotributo>`;
const activity = (id: string, period: string) => `<actividad><idActividad>${id}</idActividad><descripcionActividad>Software</descripcionActividad><periodo>${period}</periodo></actividad>`;

describe("Constancia current fiscal profile", () => {
  it.each("ABCDEFGHIJK".split(""))("reads current category %s from official description, never from the numeric ID", letter => {
    const result = parseFiscalProfile(envelope(`<datosMonotributo>${category(`${letter} LOCACIONES DE SERVICIO`)}</datosMonotributo>`), target);
    expect(result).toEqual({ status: "found", condition: "no-determinada", reason: "no_supported_tax", razonSocial: "TEST SA", fiscalProfile: { monotributoCategory: { category: letter, id: 11, description: `${letter} LOCACIONES DE SERVICIO`, period: "202408" }, activities: [] } });
  });
  it("includes official monotributo activities and deduplicates all sources by ID and period without losing descriptions", () => {
    const xml = envelope(`<datosMonotributo>${activity("960990", "202402")}${activity("620100", "201904")}<actividadMonotributista><idActividad>631100</idActividad><periodo>202401</periodo></actividadMonotributista><impuesto><idImpuesto>20</idImpuesto><estadoImpuesto>AC</estadoImpuesto></impuesto></datosMonotributo><datosRegimenGeneral>${activity("620100", "201904").replace("Software", "Other description")}${activity("631100", "202401")}${activity("620100", "202501")}</datosRegimenGeneral>`);
    expect(parseFiscalProfile(xml, target)).toEqual({
      status: "found", condition: "monotributista", reason: "explicit_tax", razonSocial: "TEST SA",
      fiscalProfile: {
        monotributoCategory: null,
        activities: [
          { id: 960990, period: "202402", description: "Software" },
          { id: 620100, period: "201904", description: "Software" },
          { id: 631100, period: "202401", description: "Software" },
          { id: 620100, period: "202501", description: "Software" },
        ],
      },
    });
  });
  it("reads singleton monotributo and repeated general activities with their own periods", () => {
    const result = parseFiscalProfile(envelope(`<datosMonotributo><actividadMonotributista><idActividad>620100</idActividad><periodo>201904</periodo></actividadMonotributista><impuesto><idImpuesto>20</idImpuesto><estadoImpuesto>AC</estadoImpuesto></impuesto></datosMonotributo><datosRegimenGeneral>${activity("620100", "201904")}${activity("631100", "202401")}</datosRegimenGeneral>`), target);
    expect(result.condition).toBe("monotributista");
    expect(result.fiscalProfile).toEqual({ monotributoCategory: null, activities: [{ id: 620100, description: "Software", period: "201904" }, { id: 631100, description: "Software", period: "202401" }] });
  });
  it.each([category("L INVALID"), category("B LOCACIONES DE SERVICIO", "202413"), category("B LOCACIONES DE SERVICIO", "202408", "bad"), category("UNKNOWN"), category("B") + category("C")])("does not invent a category from malformed or contradictory data", value => {
    expect(parseFiscalProfile(envelope(`<datosMonotributo>${value}</datosMonotributo>`), target).fiscalProfile.monotributoCategory).toBeNull();
  });
  it("leaves absent values unavailable and excludes malformed activities", () => {
    expect(parseFiscalProfile(envelope(`<datosRegimenGeneral>${activity("x", "201904")}${activity("620100", "202400")}</datosRegimenGeneral>`), target).fiscalProfile).toEqual({ monotributoCategory: null, activities: [] });
  });
  it("preserves strict IVA/name parsing and rejects provider errors and wrong identities", () => {
    for (const xml of [envelope("<errorMonotributo><error>SECRET</error></errorMonotributo>"), envelope("").replace(target, "20123456786"), "<broken>"]) expect(() => parseFiscalProfile(xml, target)).toThrow();
  });
  it("returns no fiscal values for the documented not-found result", () => {
    const xml = `<Envelope><Body><getPersona_v2Response><personaReturn><errorConstancia><error>No existe persona con ese Id</error><idPersona>${target}</idPersona></errorConstancia></personaReturn></getPersona_v2Response></Body></Envelope>`;
    expect(parseFiscalProfile(xml, target)).toEqual({ status: "not_found", condition: "no-determinada", reason: "not_found", fiscalProfile: { monotributoCategory: null, activities: [] } });
  });
});
