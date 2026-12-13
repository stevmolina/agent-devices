# Brief del video final (para agentes y equipo)

Video de ~60 s. El pitch de abajo es la voz en off y el video corre de principio a fin. Entrega antes de las 18:00 (link de YouTube o Loom para el formulario).

## Regla principal

Los organizadores piden proyectos que **realmente hackeen, no un falso MVP**. Todo lo que se vea tiene que ser una grabación real de Agent Devices. Nada de mockups que simulen resultados.

- Rotular lo que es simulado: "Simulador de iPhone", "Perfil de navegador (emulación)". Nunca decir "iPhone" si no es un iPhone físico.
- Si un dispositivo que nombra el guion no está grabado de verdad (hoy: **Windows** y **Samsung/Android** no están confirmados en el repo), avisar a Martín para cambiar la voz en off antes de editar. No se muestra algo que no corrió.

## Guion (voz en off, Martín)

Le dimos a nuestros agentes una sola misión: construir la app de reservas de Huerta y que funcione perfecto en todos los dispositivos. No solo en la web, en Windows o en Mac, sino también en un Samsung y en un iPhone. Y que la prueben como lo haría un usuario.

Hoy en día diríamos que es súper sencillo, ya que no paramos de escuchar que es el mejor momento para lanzar apps de toda la historia de la humanidad, y nunca fue tan fácil hacerlo.

Pero en la práctica no es tan así: una app tiene que funcionar en web, Linux, Windows, Mac, iOS y Android. Hay que adaptar el código una y otra vez, configurando entornos diferentes, y es un proceso lento, costoso y realmente muy tedioso. Y eso tiene que cambiar.

Por eso creamos Shiply, la única herramienta en el mercado que le da a tu agente todos los dispositivos que necesita para adaptar y probar tu app en todas las plataformas al mismo tiempo.

Hablamos con mentores que tienen este mismo problema, y nos dijeron que es un producto que necesitan y usarían.

Creemos que las buenas ideas tienen que llegar a todo el mundo. Hoy cualquiera puede crear una app. Con Shiply, cualquiera puede usarla.

## Plano por plano

| Tiempo aprox. | Voz en off | Qué se ve | Fuente / responsable |
| --- | --- | --- | --- |
| 0-10 s | "Le dimos a nuestros agentes una sola misión…" | El prompt de la misión escrito en pantalla. Los agentes arrancan: terminal o log del CLI con las sesiones reservándose. | Steven (infra) |
| 10-20 s | "…web, Windows, Mac, Samsung, iPhone… que la prueben como un usuario" | Grilla con cada dispositivo prendiéndose, uno al lado del otro, con su rótulo real. | Steven (grabaciones) + Fede (layout) |
| 20-35 s | "Hoy en día diríamos… lento, costoso, tedioso" | La app de Huerta construyéndose en paralelo en todas las pantallas (builds corriendo, logs). Ritmo rápido. | Steven |
| 35-45 s | "Por eso creamos Shiply…" | La app de Huerta funcionando en todas las pantallas a la vez: elegir sede → reservar sala → elegir horario → confirmar. | Gio (QA) + Fede |
| 45-52 s | "Hablamos con mentores…" | **El reporte de QA**: grilla verde/rojo por plataforma, una celda en rojo (la reserva queda corrida una hora), se abre el video en el segundo exacto del fallo. | Gio (QA) + Fede (dashboard) |
| 52-60 s | "Creemos que las buenas ideas… Con Shiply, cualquiera puede usarla." | Todo en verde después del arreglo, y cierre con el logo de Shiply. | Fede |

El reporte con el fallo (45-52 s) es obligatorio aunque la voz no lo nombre: es lo que nos diferencia de alquilar máquinas.

## App que se muestra

La app de reservas de Huerta, según `docs/demo-app-huerta.md`. Tenemos autorización de Huerta para usar su marca. Bug sembrado para el reporte: zona horaria, la reserva queda corrida una hora en una plataforma.

## Formato

- 16:9, 1080p, ~60 s.
- Subtítulos en castellano (mucha gente lo ve sin sonido).
- Paleta y tipografía: las define Fede.
- Cierre: placa con "Shiply".
- Exportar .mp4 y subir a YouTube (no listado) o Loom. El link va en el campo "Demo URL o video" del formulario.

## Checklist antes de entregar

- [ ] Cada pantalla es una grabación real de Agent Devices.
- [ ] Cada dispositivo tiene su rótulo correcto (simulador / emulación / físico).
- [ ] Los dispositivos que nombra la voz en off aparecen de verdad; si no, se cambió la voz.
- [ ] Se ve el reporte con una falla y el video del fallo.
- [ ] Sin claves, cuentas reales, tokens ni datos personales en pantalla.
- [ ] Dura 60 s o menos.
- [ ] Link probado en una ventana de incógnito.
