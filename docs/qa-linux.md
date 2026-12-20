# QA local de Huerta Humboldt en Linux

Esta prueba privada usa la [demo sintética de Huerta](https://github.com/stevmolina/agent-devices/tree/27ae31d8fde314a7fb3ab9263129c366edd19dc8). Exporta su interfaz web y ejecuta la API original con SQLite en memoria. Cada intento empieza con una base y un perfil nuevos. No usa el sitio comercial, WorkOS, credenciales ni dispositivos externos.

## Reproducir

Usá Linux, Node 24.14 o superior, pnpm 12.11.2, Git, FFmpeg y las dependencias de Linux de Playwright. Desde la raíz de un checkout de confianza, la preparación inicial descarga el código fijado, las dependencias y los navegadores. Se detiene si ya existe la carpeta de la demo.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
bash scripts/prepare-huerta.sh
pnpm exec tsc --noEmit
pnpm qa:verify
```

El último comando realiza una matriz de seis destinos y ejecuta los veinte controles. Para verificar de nuevo los archivos de una matriz terminada sin abrir los navegadores, usá su identificador.

```bash
QA_USER=demo QA_RUN=run-YYYYMMDDHHMMSS-xxxxxxxx pnpm qa:verify
```

Para ejecutar solo el flujo, usá `pnpm qa:linux`. Toma por defecto el usuario del sistema. Ejemplos con cambios y precios **ficticios**, en centavos de dólar por minuto. El segundo y tercer ejemplo requieren un identificador previo del mismo usuario.

```bash
pnpm qa:linux '{"user":"demo","changes":["ios/Booking.swift","android/Booking.kt"],"rates":{"nomac":2,"runCloud":2},"minutes":2,"dailyCents":30}'
pnpm qa:linux '{"user":"demo","compare":"run-YYYYMMDDHHMMSS-xxxxxxxx"}'
pnpm qa:linux '{"user":"demo","retry":"run-YYYYMMDDHHMMSS-xxxxxxxx"}'
```

## Qué comprueba

1. El motor local de QA reserva Sala Patio para cuatro, de 15 a 16 h. Comprueba el saldo de 9, el débito a 7, la cancelación, el reintegro y la desaparición de la reserva. Ejecuta once controles en ocho pasos por destino. Chromium, Firefox y WebKit corren en Linux. Pixel, iPhone y compacto son perfiles web. WebKit en Linux no valida Safari de iOS.
2. El motor guarda capturas y videos por intento. Ante un valor inesperado repite solo esa celda hasta tres intentos en total. Un bloqueo, un error o evidencia incompleta frenan la simulación. La opción `retry` selecciona solo destinos fallidos, bloqueados o incompletos de la corrida indicada. Se rechaza una repetición vacía. La comparación usa los controles, el entorno y la evidencia del motor existente.
3. Sin `changes` se leen cambios locales respecto de HEAD y archivos sin seguimiento del repositorio actual. Las reglas por ruta son orientativas. Para cambios ya confirmados o de otra app, pasá nombres de archivo. La lista orienta la simulación, no cambia el código de Huerta probado. Una modificación web termina en Linux. Código nativo común pide ambos móviles. iOS agrega una Mac para compilar salvo que `iosBuildReady` sea verdadero. Los cambios propios de macOS piden Mac. Se prepara el plan antes de abrir sesiones.
4. El coordinador cotiza con el enrutador existente. NoMac simula Mac e iOS. Run Cloud simula Android e iOS. Se elige el menor costo compatible. Las tarifas de ejemplo no constituyen una oferta. El límite diario ficticio es cero por defecto, con máximo de 1000 centavos y tope mensual de 5000 por usuario en UTC. El registro local descuenta el plan completo de forma atómica. Los límites de sesión son configurables con `rates.capacity`, `rates.idleMs` y `rates.maxMinutes`, por defecto 1, 30000 y 5. La capacidad se aplica por instancia. Cada operación es simulada. Se libera por finalización, error, inactividad o vencimiento antes del reporte.
5. Abrí el archivo local `index.html` indicado al terminar. Junto a él quedan `report.json`, los videos y las capturas. Los permisos del directorio son 0700. Los identificadores de usuario separan datos de prueba dentro de una cuenta local de confianza. No autentican personas ni aíslan procesos con el mismo usuario del sistema.

## Costo cero

En el proceso servidor, `DEVICES_ZERO_COST=1` prevalece incluso con `DEVICES_ALLOW_BOOKINGS=1`. Rechaza nuevas reservas por HTTP y MCP, en las operaciones internas y al adquirir desde el catálogo. Conserva la lectura y liberación. No apaga recursos existentes. Sin la variable o con valor 0 siguen las reglas anteriores. Una opción inválida impide el inicio. La prueba usa dos adaptadores instrumentados sin red y verifica que ninguno recibió llamadas de adquisición. No se conectó un proveedor real.

El comando local fija ese modo solo en su proceso y nunca crea un catálogo real. Solo acepta opciones estructuradas. El servidor temporal escucha en la interfaz local, exige una clave efímera para acceder a la demo y cierra al finalizar. El navegador restringe las solicitudes al mismo origen y bloquea WebSockets y service workers. No hay un servicio compartido que reciba comandos. La separación está pensada para esta demo de confianza, sin aislamiento del sistema operativo para ejecutar proyectos desconocidos.
