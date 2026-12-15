# Respaldo y recuperación de Facturly

La herramienta usa una conexión explícita de PostgreSQL. No carga `.env` ni arranca Facturly o Inngest. Conservá `EMISSIONS_ENABLED=false` tanto en la aplicación como en la consola. Los comandos se ejecutan desde la raíz con Node 22 y las herramientas de PostgreSQL en el PATH.

## Ensayo sin datos reales

```powershell
$env:EMISSIONS_ENABLED = 'false'
node scripts/verify-postgres-backup.mjs
```

El ensayo crea un servidor local temporal con contraseña aleatoria, aplica las migraciones y genera datos ficticios. Compara todas las filas públicas, los índices y las restricciones. Comprueba que una clave equivocada, un archivo modificado, la falta del bloqueo de emisión o un destino remoto impidan restaurar. En Windows también ejecuta el comando diario con un perfil temporal. Al salir, apaga el servidor. Los archivos del ensayo quedan en `test-results/restore-drill-*` y se descarta la clave temporal.

## Preparación de la base operativa

1. Identificá el origen y usá un rol con lectura completa para el respaldo. Definí `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` y una ruta absoluta a `PGPASSFILE` con permisos restringidos. Para un origen remoto usá `PGSSLMODE=verify-full` y la CA de confianza en `PGSSLROOTCERT`.
2. Proporcioná `FACTURLY_BACKUP_KEY` desde un gestor de secretos. Debe contener 32 bytes aleatorios expresados en 64 caracteres hexadecimales. Guardá una copia recuperable e independiente del equipo. Conservá por separado la clave AES original de Facturly, los archivos subidos y la configuración de acceso. El respaldo de la base no los reemplaza.
3. Usá una carpeta restringida fuera del repositorio, con espacio libre y soporte para enlaces duros, por ejemplo NTFS. Copiá los archivos terminados a un segundo medio protegido. El programa no borra copias anteriores. Controlá espacio y antigüedad.

```powershell
node scripts/postgres-backup.mjs backup D:\Respaldos\Facturly
```

El archivo `.fpg` contiene un volcado personalizado comprimido y cifrado con AES-256-GCM. El máximo comprimido es 256 MiB y se procesa en memoria. Un código de salida distinto de cero o un archivo `.partial` exige revisar el resultado. No hay restauración sobre una base existente.

## Programación opcional en Windows

Ejecutá desde una instalación estable y protegida. El modo Plan solo muestra el horario. Register crea la tarea diaria para el usuario conectado, sin elevar privilegios y sin reemplazar una configuración existente. La hora es local y se puede cambiar con `-At`. La clave queda protegida por DPAPI en el perfil de Windows. Mantené disponible el archivo de contraseñas y la ruta de los binarios.

```powershell
powershell.exe -NoProfile -File .\scripts\daily-postgres-backup.ps1 -Mode Plan -At 20:00
powershell.exe -NoProfile -File .\scripts\daily-postgres-backup.ps1 -Mode Register -Destination D:\Respaldos\Facturly -At 20:00
Get-ScheduledTaskInfo -TaskName Facturly-PostgreSQL-Backup
```

Verificá el último resultado, la fecha de la copia y una restauración periódica. Para pausar la tarea usá `Disable-ScheduledTask -TaskName Facturly-PostgreSQL-Backup`. Si el usuario no inicia sesión, esta tarea no garantiza una copia diaria.

## Restauración de control

En un clúster local aislado, configurá `PGHOST=127.0.0.1`, puerto, usuario con permiso de crear bases, credenciales locales y la clave de la copia. Usá únicamente respaldos propios de origen confiable. Mantené desconectados los procesos de emisión.

```powershell
node scripts/postgres-backup.mjs restore D:\Respaldos\Facturly\archivo.fpg
```

La herramienta autentica la copia antes de crear una base nueva con prefijo `facturly_restore_`. Solo considerá válida la restauración con salida cero. La carga usa una transacción y omite roles propietarios y permisos originales. Revisá permisos antes de cualquier uso operativo.

Contrastá empresas y delegaciones, auditoría, totales, CAE y numeración por ambiente, CUIT, punto de venta y tipo. Verificá solicitudes, intentos y reservas pendientes. Una copia anterior puede perder autorizaciones posteriores. Conciliá con ARCA mediante consultas antes de reanudar el trabajo. Nunca reenvíes automáticamente comprobantes inciertos. Una restauración exitosa no autoriza cambiar la base activa ni habilitar la emisión.
