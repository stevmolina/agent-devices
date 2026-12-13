# Huerta Demo · API local

Demo independiente con datos ficticios. Usá Node 26 desde la raíz. No hace falta instalar dependencias.

```sh
node server/index.ts
# En otra terminal
node --test server/*.test.ts
curl -H 'X-Profile: malena' http://127.0.0.1:4179/state
```

El servidor escucha en la interfaz local. Podés cambiar `PORT`, `HOST` y `HUERTA_DB` (por defecto `server/demo.sqlite`). Usá una base nueva por escenario o `:memory:` para descartar todo al salir. No lo expongas a Internet. El selector de perfiles reemplaza la autenticación y permite probar cualquier rol. No uses datos reales.

En iOS Simulator usá la misma dirección que en la Mac. En Android Emulator usá `http://10.0.2.2:4179`. Para un teléfono físico, usá una red privada de confianza y configurá `HOST` con la IP local de la Mac. Apuntá los dos clientes a la misma API.

## Probar una reserva

El [contrato TypeScript](../shared/contract.ts) detalla cada entrada y respuesta. Todas las acciones llevan una clave nueva por intento lógico. Para reintentar el mismo pedido conservá el cuerpo y la clave. Si se corta la conexión consultá primero `GET /operations/{clave}` con el mismo perfil. Una respuesta de error incluye `code` y `message`.

```sh
base=http://127.0.0.1:4179
accion() {
  curl -sS -H "X-Profile: $1" -H "Idempotency-Key: $2" -H 'Content-Type: application/json' -d "$3" "$base/action"
}
accion malena "$(uuidgen)" '{"type":"reset"}'
cotizacion=$(accion malena "$(uuidgen)" '{"type":"quote","kind":"room","roomId":"patio","siteId":"humboldt","date":"2026-12-15","start":"15:00","duration":60,"people":4,"screen":true}' | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).id')
clave=$(uuidgen)
accion malena "$clave" "{\"type\":\"confirm\",\"quoteId\":\"$cotizacion\"}"
curl -sS -H 'X-Profile: malena' "$base/operations/$clave"
curl -sS -H 'X-Profile: recepcion' "$base/state"
```

El reinicio afecta a todos los perfiles de esa base y borra los comprobantes anteriores. El reloj arranca el 15 de diciembre de 2026 a las 10:10 en Buenos Aires y solo avanza con `{"type":"advance","minutes":10}`. Las cotizaciones y los códigos de recepción duran cinco minutos. Cada oferta de espera dura diez minutos. El QR identifica una reserva para registrar la llegada en recepción. No abre puertas.

## Decisiones de la demo

- SQLite guarda un escenario pequeño en un documento y los comprobantes en una tabla con clave única por perfil y operación. La migración y la semilla corren al abrir una base nueva. Cada escritura usa `BEGIN IMMEDIATE`, lee el último estado y confirma inventario, movimientos y respuesta juntos. Un error de negocio guarda solo su respuesta. Este diseño serializa escrituras y conserva el historial durante toda la demo.
- Las cotizaciones no guardan cupo. Los intervalos incluyen el inicio y excluyen el fin. La sala se cobra en créditos por hora, redondeados hacia arriba. El escritorio usa una jornada completa por fecha y persona. El cambio de una reserva futura conserva la referencia y cobra la diferencia. Las reservas monetarias requieren cancelar y volver a comprar para cambiar de horario.
- Antes del inicio y sin ingreso registrado se devuelve el total. Una cancelación operativa forzada por bloqueo devuelve el total. El proveedor de prueba registra devoluciones pendientes hasta recibir el evento simulado de reintegro. Las órdenes usan centavos de ARS y no calculan IVA. No hay catálogo vigente de créditos extra.
- La recepción de ejemplo solo opera Humboldt. Los pedidos especiales y administrativos quedan para revisión manual. La aprobación de una prueba crea una reserva gratuita. Los registros de soporte, baja y cambio de plan no ejecutan cambios contractuales.
- Los precios base y direcciones provienen del brief. Los recursos, capacidades, horarios de reserva, excepciones, promociones y reglas son ejemplos. Para producción hacen falta contratos y reglas comerciales validados, identidad, pagos y servicios oficiales. La demo no se conecta a esos servicios.
