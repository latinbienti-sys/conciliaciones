# Conciliación bancaria · Latinbien

Web para conciliar estados de cuenta contra el registro interno (fecha, referencia, monto, nombre, banco).
Cloudflare Worker + base D1. No escribe en Odoo.

- Carga masiva de Excel/CSV (registro interno y estados de cuenta) con elección de columnas y vista previa.
- Conciliación automática: referencia + monto, luego monto + fecha (±3 días) solo si el par es único.
- Cruce manual, casilla "Verificado" con nota para partidas sin contraparte, exportar a Excel.
- Usuarios propios con roles: admin, operador, consulta.

## Local
    npm run db:local      # crea la base local
    npx wrangler dev      # necesita .dev.vars con SESION_SECRETO y CLAVE_INICIAL
    npm test

## Publicar
Crear la base D1 (`wrangler d1 create conciliacion-latinbien`), poner su id en `wrangler.jsonc`,
cargar los secretos `SESION_SECRETO` y `CLAVE_INICIAL`, aplicar `schema.sql` con `--remote` y `wrangler deploy`.
