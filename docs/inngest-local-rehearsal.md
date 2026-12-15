# Ensayo aislado de reintento con Inngest

El ensayo usa el binario local de Inngest, el job real de emisión y los handlers HTTP de importación y solicitudes. No levanta Next ni un navegador; sustituye autenticación, base de datos y gateway fiscal por una sesión sintética, PGlite temporal y ARCA fake. Aplica migraciones **solo** al PGlite descartable. Los handlers escuchan en loopback, y el proceso de prueba rechaza cualquier otro destino de red. El daemon tiene puertos aleatorios, autodetección desactivada y configuración temporal; no usa los servicios en 3000/8288. No ejecutar en una máquina expuesta a una red no confiable: algunas versiones del CLI abren listeners auxiliares de Connect aunque la API HTTP se vincule a loopback.

Desde la raíz, en PowerShell, con un binario de Inngest Dev Server ya instalado (probado con 1.53.0):

```powershell
$env:FACTURLY_REHEARSAL_BINARY = 'C:\ruta\local\inngest.exe'
$env:FACTURLY_REHEARSAL_ROWS = '2'
Remove-Item Env:FACTURLY_REHEARSAL_RESTART -ErrorAction SilentlyContinue
Remove-Item Env:FACTURLY_REHEARSAL_SIGNED, Env:FACTURLY_REHEARSAL_DURABLE, Env:FACTURLY_REHEARSAL_REDIS_RESTART -ErrorAction SilentlyContinue
node node_modules/vitest/vitest.mjs run --config vitest.inngest-rehearsal.config.ts --silent=passed-only
```

Para el ensayo de 500, repetir con `FACTURLY_REHEARSAL_ROWS='500'`. El fault injector detiene el paso siguiente cuando se completó exactamente la mitad del lote: el daemon entrega el callback terminal del SDK, se registra `failedAt`, y el reintento desde el handler emite exclusivamente los restantes. El ensayo comprueba cantidad y numeración única de envíos fake. La aprobación inicial no emite.

Para comprobar la pérdida de cola al cortar el daemon, repetir con `FACTURLY_REHEARSAL_RESTART='1'`. Se corta el daemon propio a mitad del lote mientras el siguiente paso está detenido y se reinicia con el mismo directorio y `--persist`. En la configuración local por defecto se observó que, tras resincronizar, no había callback terminal, el mismo intento seguía activo, el reintento devolvía 409 y no hubo nuevos envíos. Esto **no** demuestra recuperación automática; comprueba que la app se bloquea de forma segura ante la falta de evidencia terminal. No usar el paso del tiempo como autorización para reintentar. En el [código del Dev Server probado](https://github.com/inngest/inngest/blob/d7720d230/pkg/devserver/devserver.go#L234-L312), la persistencia de SQLite y el almacenamiento Redis en memoria son decisiones separadas.

## Cola duradera: ensayo validado

El binario instalado se identificó como `1.53.0-d7720d230`. En esa versión, [`inngest dev` no configura Redis externo](https://github.com/inngest/inngest/blob/d7720d230/cmd/devserver/devserver.go#L99-L133); su ayuda tampoco ofrece `--redis-uri`. [`inngest start` sí pasa `--redis-uri` a la configuración del daemon](https://github.com/inngest/inngest/blob/d7720d230/cmd/start/start.go#L100-L137) y exige claves de firma y de eventos. **No alcanza con agregarle un flag al comando `dev`**. El soporte para Redis externo no demuestra que la ejecución interrumpida se recupere.

El modo durable del ensayo crea un Redis descartable mediante el CLI local de Docker y usa el mismo directorio SQLite entre arranques de Inngest. No acepta una URL Redis externa ni usa el entorno/configuración de Docker del operador. Solo admite la imagen local `redis:7.4-alpine` (`--pull=never`), con puerto efímero publicado exclusivamente en `127.0.0.1`, AOF con `appendfsync always` y volumen temporal propio. Las claves de eventos y firma son aleatorias, válidas solo para el ensayo. Se eliminan únicamente el contenedor y volumen etiquetados como propios de ese ensayo.

Requisitos de laboratorio: motor Docker Linux local ya iniciado y la imagen ya cargada en ese motor; no hace falta Docker en la PC de destino para usar Facturly. En Windows el harness conecta al pipe local de Docker Desktop Linux; en Linux al socket Unix estándar, sin heredar ningún endpoint/contexto remoto. Desde PowerShell, sobre la configuración anterior:

```powershell
$env:FACTURLY_REHEARSAL_DOCKER_BINARY = (Get-Command docker.exe).Source
$env:FACTURLY_REHEARSAL_ROWS = '500'
$env:FACTURLY_REHEARSAL_RESTART = '1'
$env:FACTURLY_REHEARSAL_DURABLE = '1'
Remove-Item Env:FACTURLY_REHEARSAL_REDIS_RESTART -ErrorAction SilentlyContinue
node node_modules/vitest/vitest.mjs run --config vitest.inngest-rehearsal.config.ts --silent=passed-only
$env:FACTURLY_REHEARSAL_REDIS_RESTART = '1'
node node_modules/vitest/vitest.mjs run --config vitest.inngest-rehearsal.config.ts --silent=passed-only
```

La primera ejecución corta solo Inngest; la segunda también corta Redis y verifica que se cargó su AOF. La barrera se coloca antes de la fila 251. Debe continuar el mismo intento o llegar una notificación terminal que habilite un reintento seguro; en ambos casos se exigen **500 comprobantes únicos y 500 envíos totales**, con el alcance y entorno originales. Si queda bloqueado, **la prueba de recuperación falla** aunque la protección haya evitado duplicados. Estos dos casos no reinician el worker/PGlite ni Windows, y no sustituyen una prueba de corte completo o aceptación fiscal sin respuesta.

**Resultado en Windows (8/12/2026):** pasaron ambos ensayos con Inngest 1.53.0 y Redis 7.4 Alpine. Se cortaron los procesos con 250 comprobantes terminados: **solo Inngest** (85 s) e **Inngest y Redis** (70 s, con recarga del AOF verificada). Cada lote terminó con 500 comprobantes únicos y exactamente 500 envíos al simulador, sin cambiar el alcance ni el entorno confirmado. El resultado no distingue entre la continuación del mismo intento y el reintento habilitado por una notificación terminal. No se usó Neon ni ARCA real.

Para probar únicamente el arranque firmado con `inngest start` y la entrega terminal, sin verificar recuperación durable ni depender de Docker, usar `FACTURLY_REHEARSAL_SIGNED='1'` y quitar `FACTURLY_REHEARSAL_RESTART`, `FACTURLY_REHEARSAL_DURABLE` y `FACTURLY_REHEARSAL_REDIS_RESTART`. Este modo pasó con 2 y 500 filas: el callback terminal habilitó el reintento y no se duplicaron envíos. Sin esos indicadores, se conserva el ensayo original con `inngest dev`.

## Recuperación desde la app sin Docker

Con la emisión desactivada y el mismo entorno fiscal de la solicitud, abrí **Lotes → Recuperar lote interrumpido**. Verificá la selección y elegí **Recuperar sin emitir**. Si la serie sigue en uso, esperá a que termine el período de seguridad. PostgreSQL guarda el cambio de intento y los resultados. La app consulta las reservas dudosas y conserva las autorizaciones. Si se corta la conexión, actualizá el lote y repetí la recuperación cuando corresponda. Los resultados sin confirmar bloquean el reintento.

Para repetir el ensayo de corte a mitad de lote con el simulador, usá FACTURLY_REHEARSAL_RESTART=1, FACTURLY_REHEARSAL_ROWS=500, FACTURLY_REHEARSAL_DURABLE=0 y FACTURLY_REHEARSAL_REDIS_RESTART=0. La prueba exige que la recuperación deje 250 ventas pendientes, que la emisión pausada rechace el reintento y que un reintento separado, exclusivo del simulador, complete la selección original sin duplicados.

## Etapa 5 · Dos cortes con 500 ventas

Ejecutar desde la raíz con `EMISSIONS_ENABLED=false` en el archivo local. El primer ensayo usa procesos separados, un libro Excel sintético, un registro persistente del proveedor simulado y una base PGlite descartable. El proceso termina justo después de que el proveedor acepta la venta 250. El proceso nuevo comprueba que el CAE no figura en la base, simula una consulta sin conexión y recupera el resultado antes de completar el lote. Repetir el trabajo terminado debe generar cero envíos nuevos.

```powershell
$env:EMISSIONS_ENABLED = "false"
$env:FACTURLY_RESTART_ROWS = "500"
pnpm.cmd exec vitest run --config vitest.offline.config.ts src/lib/invoice-import/worker-restart.test.ts
```

Para el segundo ensayo, definir `FACTURLY_REHEARSAL_BINARY` con la ruta absoluta del ejecutable local según el ejemplo inicial. Se usó Inngest 1.53.0 sin Docker. La configuración de prueba simula el permiso para despachar exclusivamente contra el proveedor falso. El proceso mantiene la facturación desactivada. Se comprueba que las solicitudes sin ese permiso de prueba reciban HTTP 503.

```powershell
$env:EMISSIONS_ENABLED = "false"
$env:FACTURLY_REHEARSAL_FULL = "1"
$env:FACTURLY_REHEARSAL_RESTART = "1"
$env:FACTURLY_REHEARSAL_ROWS = "500"
$env:FACTURLY_REHEARSAL_DURABLE = "0"
$env:FACTURLY_REHEARSAL_SIGNED = "0"
$env:FACTURLY_REHEARSAL_REDIS_RESTART = "0"
pnpm.cmd exec vitest run --config vitest.inngest-rehearsal.config.ts --silent=passed-only
```

Tras 250 resultados se corta el proceso de Inngest y se cierran el servidor HTTP local y PGlite. Se vuelve a abrir la base desde disco y se crea otro servidor HTTP en el mismo puerto con el adaptador del SDK. Se verifica el registro del procesador en el nuevo Inngest. La ruta de recuperación de Lotes conserva los resultados anteriores y deja 250 pendientes hasta confirmar el reintento simulado.

El proceso de Vitest y el proveedor simulado permanecen vivos en el segundo ensayo. La prueba cubre los handlers de la app con sesión sintética. Quedan fuera el arranque de Windows, Next completo, el navegador y los servicios externos.
