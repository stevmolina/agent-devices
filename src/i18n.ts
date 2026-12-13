// Shared Text can receive either a full label or a single JSX text child.
// Keep names, addresses, codes and unfamiliar text untouched.
const labels = new Map<string, string>([
  ['Cerrar calendario', 'Close calendar'],
  ['Elegir día en el calendario', 'Choose a date on the calendar'],
  ['no está disponible con estos filtros.', 'is unavailable with these filters.'],
  ['Tu selección', 'Your selection'],
  ['Ver pagos y reintegros', 'View payments and refunds'],
  ['Cambió tu saldo.', 'Your balance changed.'],
  ['La cotización venció.', 'This quote expired.'],
  ['Revisá el costo antes de confirmar.', 'Review the cost before confirming.'],
  [
    'Cambió tu saldo. Revisá el costo antes de confirmar.',
    'Your balance changed. Review the cost before confirming.',
  ],
  ['MI PLAN', 'MY PLAN'],
  ['Inicio del ciclo', 'Cycle starts'],
  ['Última verificación', 'Last verified'],
  ['Fin del ciclo', 'Cycle ends'],
  ['Cierre del ciclo', 'Cycle ends'],
  ['Sede de registro', 'Home location'],
  ['Devolución pendiente', 'Refund pending'],
  ['Consumo', 'Used'],
  ['Saldo actual', 'Current balance'],
  ['Disponibles', 'Available'],
  ['Total de prueba', 'Demo total'],
  ['Total de la nueva reserva', 'New booking total'],
  ['Reintegro', 'Refund'],
  ['Llegada registrada', 'Checked in'],
  ['Cambio', 'Change'],
  ['Socio', 'Member'],
  ['Visita', 'Visitor'],
  ['Sáb 9–18 h', 'Sat 9–18 h'],
  ['crédito', 'credit'],
  ['Conocé los planes', 'Explore plans'],
  ['día', 'day'],
  ['[ Cuenta ]', '[ Account ]'],
  ['Recepción', 'Front desk'],
  ['Mi carnet', 'My card'],
  ['Pedir día de prueba', 'Request a trial day'],
  ['Mi plan', 'My plan'],
  ['Mi equipo', 'My team'],
  ['Usás tu cuenta personal', 'You’re using your personal account'],
  ['Usás la cuenta del equipo', 'You’re using the team account'],
  ['Pagos y reintegros', 'Payments and refunds'],
  ['Mis solicitudes', 'My requests'],
  ['en revisión', 'under review'],
  ['Perfil y privacidad', 'Profile and privacy'],
  ['[ Visitas ]', '[ Visits ]'],
  ['Explorar sedes', 'Explore locations'],
  ['Direcciones, horarios y acceso', 'Addresses, hours and access'],
  ['Organizar un evento', 'Host an event'],
  ['Consultar a recepción', 'Contact the front desk'],
  ['Controles de demo', 'Demo controls'],
  ['Cerrar sesión', 'Sign out'],
  ['Sedes', 'Locations'],
  [
    'Podés venir con tu mascota si la supervisás durante la visita.',
    'Pets are welcome if you supervise them during your visit.',
  ],
  ['· Sede de registro', '· Home location'],
  ['Recepción ·', 'Front desk ·'],
  ['Sin acceso las 24 horas.', 'No 24-hour access.'],
  [
    'Tenés acceso las 24 horas. Los invitados necesitan autorización aparte.',
    'You have 24-hour access. Guests need separate authorization.',
  ],
  [
    'Acceso las 24 horas solo para socios habilitados. Tu perfil no lo incluye.',
    '24-hour access is for authorized members only. Your profile doesn’t include it.',
  ],
  ['Consultar por esta sede', 'Ask about this location'],
  ['Barrio', 'Neighborhood'],
  ['Agenda', 'Schedule'],
  ['Comunidad', 'Community'],
  ['Personas', 'People'],
  ['Todas las sedes', 'All locations'],
  ['Todos los días', 'All days'],
  ['No hay encuentros para esta selección.', 'No events match your selection.'],
  ['Conectate para consultar los encuentros.', 'Connect to see events.'],
  ['El directorio es solo para socios.', 'The directory is for members only.'],
  ['Conectate para consultar los perfiles visibles.', 'Connect to see visible profiles.'],
  [
    'Estas personas planean ir. La reserva no confirma que estén en la sede.',
    'These members plan to visit. A booking doesn’t confirm they’re on site.',
  ],
  ['No hay perfiles visibles para esta selección.', 'No visible profiles match your selection.'],
  ['Podés preguntarle sobre', 'Ask them about'],
  [
    'Comercios ficticios. Mostrá tu carnet antes de pagar.',
    'These businesses are fictional. Show your card before paying.',
  ],
  ['No hay beneficios para esta sede.', 'No perks at this location.'],
  ['Venció el', 'Expired on'],
  ['Hasta el', 'Valid through'],
  ['Tu perfil es visible', 'Your profile is visible'],
  ['Tu perfil está oculto', 'Your profile is hidden'],
  [
    'Lo ven socios que coinciden con vos en día, sede y tipo de cuenta. Podés ocultarlo cuando quieras.',
    'Members who share your date, location and account type can see your profile. You can hide it anytime.',
  ],
  ['Ocultarme', 'Hide my profile'],
  ['Mostrar mi perfil', 'Show my profile'],
  ['Visibilidad actualizada.', 'Visibility updated.'],
  ['Bloquear', 'Block'],
  ['Reportar', 'Report'],
  ['Ambos dejarán de verse en el directorio.', 'Neither of you will see the other in the directory.'],
  ['Motivo del reporte', 'Reason for reporting'],
  ['Confirmar bloqueo', 'Confirm block'],
  ['Enviar a recepción', 'Send to front desk'],
  ['Perfil bloqueado.', 'Profile blocked.'],
  ['Reporte enviado.', 'Report sent.'],
  ['Cancelar', 'Cancel'],
  ['Último lugar', 'Last spot'],
  ['lugares libres', 'spots left'],
  ['Cupo completo · Lista de espera', 'Full · Waitlist'],
  ['Este encuentro no está disponible.', 'This event is unavailable.'],
  ['Conectate para ver este encuentro.', 'Connect to see this event.'],
  ['Organiza', 'Hosted by'],
  ['Inscripción cerrada', 'Registration closed'],
  ['Cupo de', 'Capacity'],
  ['libres ·', 'available ·'],
  ['en espera', 'on the waitlist'],
  ['Ejemplo ·', 'Example ·'],
  ['10 minutos', '10 minutes'],
  [
    'Si vence la oferta, el lugar pasa a la siguiente persona.',
    'Once the offer expires, the spot goes to the next person.',
  ],
  [
    'Si se libera un lugar, la primera persona en espera tiene 10 minutos para aceptarlo. Después pasa a la siguiente.',
    'When a spot opens up, the first person on the waitlist has 10 minutes to accept it. Then it goes to the next person.',
  ],
  ['Ver inscripciones', 'View registrations'],
  ['Eventos', 'Events'],
  ['La inscripción es solo para socios.', 'Only members can sign up.'],
  ['Si te bajás, perdés tu lugar.', 'If you leave, you’ll lose your spot.'],
  ['Confirmar baja', 'Confirm withdrawal'],
  ['Te diste de baja.', 'You’ve withdrawn.'],
  ['Mantener inscripción', 'Keep my spot'],
  ['Aceptar lugar', 'Accept spot'],
  ['Lugar aceptado.', 'Spot accepted.'],
  ['Salir de la lista', 'Leave waitlist'],
  ['Bajarme', 'Leave event'],
  ['Sumarme', 'Join event'],
  ['Anotarme en espera', 'Join waitlist'],
  ['Inscripción registrada.', 'Registration recorded.'],
  ['Actualizar cupos', 'Refresh availability'],
  ['Avanzaste el reloj 11 minutos.', 'You advanced the clock by 11 minutes.'],
  ['Probar la demo', 'Try the demo'],
  [
    'Usá dos dispositivos o ventanas. Elegí una persona distinta en cada uno y confirmá la misma sala a la vez.',
    'Use two devices or windows. Choose a different person on each and confirm the same room at the same time.',
  ],
  ['Perfiles de prueba', 'Demo profiles'],
  ['Ir a recepción', 'Go to front desk'],
  ['Reloj compartido · Buenos Aires', 'Shared clock · Buenos Aires'],
  ['Avanzar 11 minutos', 'Advance 11 minutes'],
  [
    'El reinicio borra los cambios de prueba en todos los dispositivos y vuelve al martes 15 con Malena.',
    'Resetting clears demo changes on all devices and takes you back to Tuesday the 15th as Malena.',
  ],
  ['Restablecer demo', 'Reset demo'],
  ['Reserva no disponible', 'Booking unavailable'],
  ['Verificá el perfil o volvé a tu agenda.', 'Check your profile or return to your schedule.'],
  ['Ir a Hoy', 'Go to Today'],
  ['Sin conexión · Agenda guardada', 'Offline · Schedule saved'],
  ['Volver a intentar', 'Try again'],
  ['Volver', 'Back'],
  ['Demo independiente · Datos ficticios', 'Independent demo · Fictional data'],
  ['Abrir recepción', 'Open front desk'],
  [
    'No pudimos comprobar la disponibilidad. Tu selección sigue acá.',
    'We couldn’t check availability. Your selection is saved.',
  ],
  [
    'Estamos verificando si se confirmó. Consultá tu agenda antes de volver a intentar.',
    'We’re checking whether your booking went through. Check your schedule before trying again.',
  ],
  ['Tomás · Socio', 'Tomás · Member'],
  ['Recepción · Humboldt', 'Front desk · Humboldt'],
  ['Visita · Sin plan', 'Visitor · No plan'],
  ['Lunes y viernes', 'Mondays and Fridays'],
  ['Desk · Puesto fijo', 'Desk · Dedicated desk'],
  ['Flex · Días libres', 'Flex · Unlimited days'],
  ['Revisá los avisos y el calendario en Ajustes.', 'Check reminders and calendar access in Settings.'],
  ['Ya estamos procesando tu pedido.', 'We’re already processing your request.'],
  ['¡Hola!', 'Hello!'],
  ['Ya soy miembro · Malena', 'I’m a member · Malena'],
  ['Quiero conocer Huerta', 'Explore Huerta'],
  ['Sin conexión', 'Offline'],
  [
    'No pudimos abrir tu agenda. Verificá que el servidor de prueba esté encendido.',
    'We couldn’t open your schedule. Make sure the demo server is running.',
  ],
  ['Buscando tu agenda', 'Loading your schedule'],
  ['Indicaciones copiadas.', 'Directions copied.'],
  [
    'Solo se incluyen la sede, la dirección, el día y la hora.',
    'Only the location, address, date and time are included.',
  ],
  ['Abrimos las indicaciones en Mapas.', 'Directions opened in Maps.'],
  [
    'Importá el archivo en tu calendario. Si cambia la reserva, actualizá la copia.',
    'Import the file into your calendar. If your booking changes, update your copy.',
  ],
  [
    'Podés habilitar Calendario desde Ajustes. Tu reserva sigue confirmada.',
    'You can enable calendar access in Settings. Your booking is still confirmed.',
  ],
  [
    'No hay un calendario disponible para guardar la reserva.',
    'No calendar is available to save your booking.',
  ],
  [
    'Reserva guardada en el calendario. Abrí la app para sincronizar cambios.',
    'Booking saved to your calendar. Open the app to sync changes.',
  ],
  ['Tu próxima sala', 'Your next meeting room'],
  ['Faltan 10 minutos para tu reserva de prueba.', 'Your demo booking starts in 10 minutes.'],
  [
    'Los avisos locales están disponibles en la app para iPhone y Android.',
    'Local reminders are available in the iPhone and Android apps.',
  ],
  ['Reservas', 'Bookings'],
  [
    'Activá las notificaciones desde Ajustes para recibir avisos.',
    'Enable notifications in Settings to receive reminders.',
  ],
  [
    'Te avisamos 10 minutos antes, según el reloj de tu dispositivo.',
    'We’ll remind you 10 minutes before your booking based on your device clock.',
  ],
  [
    'La fecha de prueba ya pasó en el reloj de tu dispositivo.',
    'The demo date has already passed on your device clock.',
  ],
  ['Sin cambio de saldo', 'No balance change'],
  ['Movimientos de equipo', 'Team activity'],
  ['Movimientos personales', 'Personal activity'],
  ['Todavía no hay movimientos.', 'No activity yet.'],
  ['Conectate para ver los movimientos.', 'Connect to see your activity.'],
  ['Pase diario', 'Day pass'],
  ['Escritorio', 'Desk'],
  ['Cancelada', 'Canceled'],
  ['Ver reserva', 'View booking'],
  ['Ver movimiento', 'View transaction'],
  ['Equipo', 'Team'],
  ['Cuenta personal', 'Personal account'],
  ['Referencia', 'Reference'],
  ['Reserva', 'Booking'],
  ['Consultar movimiento', 'Ask about transaction'],
  ['Movimiento', 'Transaction'],
  ['por mes', 'per month'],
  ['Puesto fijo en tu sede', 'Dedicated desk at your home location'],
  ['Días habilitados sin puesto fijo', 'Eligible days without a dedicated desk'],
  ['· Cuenta personal', '· Personal account'],
  ['días', 'days'],
  ['créditos', 'credits'],
  ['· Salas en las tres sedes', '· Rooms at all three locations'],
  ['Cierre del ciclo ·', 'Cycle ends ·'],
  ['Sede de registro ·', 'Home location ·'],
  ['No tenés una membresía activa.', 'You don’t have an active membership.'],
  ['de equipo', 'for the team'],
  ['Planes · Ejemplo', 'Plans · Example'],
  ['+ IVA por mes', '+ VAT per month'],
  ['Pedir cambio a', 'Request a switch to'],
  ['Consultar por', 'Ask about'],
  ['Solicitar baja del plan', 'Request plan cancellation'],
  ['· Pases restantes', '· Remaining passes'],
  ['Guardar asignación', 'Save allocation'],
  ['Asignación guardada.', 'Allocation saved.'],
  ['Conectate para consultar tu equipo.', 'Connect to see your team.'],
  ['No tenés un equipo asignado.', 'You’re not assigned to a team.'],
  ['Tenés', 'You have'],
  ['para usar hasta el', 'to use by'],
  ['Cuenta para reservar', 'Booking account'],
  [
    'Si cambiás de cuenta, volvé a cotizar antes de confirmar.',
    'If you switch accounts, get a new quote before confirming.',
  ],
  ['Cuenta actualizada.', 'Account updated.'],
  [
    'Cuando aumentás los pases de un integrante, se descuentan de los tuyos. Si los reducís, vuelven a tu saldo.',
    'Extra passes you assign to a member come from your balance. Reducing their allocation returns passes to you.',
  ],
  ['Asignación ·', 'Allocation ·'],
  ['en el equipo', 'on the team'],
  [
    'Elegí el equipo para ver sus créditos y tus movimientos.',
    'Select the team to see its credits and your activity.',
  ],
  ['Pago aprobado', 'Payment approved'],
  ['Pago pendiente', 'Payment pending'],
  ['Pago rechazado', 'Payment declined'],
  ['Reintegrado', 'Refunded'],
  ['Reintegro pendiente', 'Refund pending'],
  ['Pagos', 'Payments'],
  [
    'Comprobantes de demo · Sin cobros reales ni validez fiscal.',
    'Demo receipts · No real charges. Not valid for tax purposes.',
  ],
  ['Consultar estado', 'Check status'],
  ['No pudimos actualizar los pagos.', 'We couldn’t refresh payments.'],
  ['Todavía no hay pagos.', 'No payments yet.'],
  ['Conectate para consultar tus pagos.', 'Connect to see your payments.'],
  ['Orden', 'Order'],
  ['Sin reserva asociada.', 'No linked booking.'],
  ['Simular', 'Simulate'],
  ['aprobación', 'approval'],
  ['Pago actualizado.', 'Payment updated.'],
  ['Día de prueba', 'Trial day'],
  ['Evento a medida', 'Custom event'],
  ['Cambio de plan', 'Plan change'],
  ['Baja del plan', 'Plan cancellation'],
  ['Baja de cuenta', 'Account closure'],
  ['Reportar perfil', 'Report profile'],
  ['Consulta a recepción', 'Front desk inquiry'],
  ['En revisión', 'Under review'],
  ['Aprobada', 'Approved'],
  ['Rechazada', 'Declined'],
  ['Solicitudes', 'Requests'],
  ['No pudimos actualizar las solicitudes.', 'We couldn’t refresh requests.'],
  ['Todavía no hiciste ningún pedido.', 'You haven’t submitted any requests yet.'],
  ['Conectate para consultar tus solicitudes.', 'Connect to see your requests.'],
  ['Consultar por un evento', 'Ask about an event'],
  ['Otra consulta', 'Other inquiry'],
  ['El día de prueba es para visitas.', 'Trial days are for visitors.'],
  ['Solicitud enviada', 'Request sent'],
  ['Recibimos tu pedido. Podés seguirlo en Solicitudes.', 'We received your request. Track it in Requests.'],
  ['Ver solicitudes', 'View requests'],
  [
    'La prueba es gratis. Esperá la confirmación del equipo antes de venir.',
    'Your trial is free. Wait for the team to confirm before visiting.',
  ],
  [
    'Contanos qué necesitás. El pedido no reserva el espacio.',
    'Tell us what you need. This request doesn’t reserve the space.',
  ],
  [
    'La fecha es tentativa. Tu plan y tus reservas siguen vigentes hasta que el equipo revise el pedido y confirme las condiciones.',
    'The date is tentative. Your plan and bookings stay active until the team reviews your request and confirms the terms.',
  ],
  [
    'El equipo revisará tus reservas y pagos pendientes. Enviar el pedido no elimina tu cuenta ni cancela reservas.',
    'The team will review your bookings and outstanding payments. Sending this request won’t delete your account or cancel bookings.',
  ],
  ['Sede', 'Location'],
  ['Fecha de cambio solicitada', 'Requested change date'],
  ['Fecha solicitada', 'Requested date'],
  ['Ingresá una fecha válida a partir de hoy.', 'Enter a valid date starting today.'],
  ['Cantidad de personas', 'Number of people'],
  ['Armado del espacio', 'Room layout'],
  ['Necesidades técnicas', 'Technical requirements'],
  ['Comentarios (opcional)', 'Comments (optional)'],
  ['Detalle del pedido', 'Request details'],
  ['Enviar solicitud', 'Send request'],
  ['Privacidad', 'Privacy'],
  ['Aparecés en Personas', 'You’re listed in People'],
  [
    'Si participás, otros socios que reservaron para el mismo día y sede en la misma modalidad de cuenta pueden ver los datos de abajo. Podés ocultarte y seguir reservando.',
    'If you opt in, members who book the same date and location with the same account type can see the details below. You can hide your profile and still book.',
  ],
  ['Ocultar mi perfil', 'Hide my profile'],
  ['Perfil oculto.', 'Profile hidden.'],
  ['Perfil visible.', 'Profile visible.'],
  ['Nombre elegido', 'Display name'],
  ['Proyecto', 'Project'],
  ['Oficio', 'Occupation'],
  ['Podés consultarme sobre', 'Ask me about'],
  ['Guardar perfil', 'Save profile'],
  ['Perfil guardado.', 'Profile saved.'],
  ['Solicitar baja de cuenta', 'Request account closure'],
  [
    'No se pudo verificar el resultado. Actualizá la cuenta.',
    'We couldn’t verify the result. Refresh your account.',
  ],
  ['Necesitás conexión para confirmar.', 'Connect to confirm.'],
  ['Verificando…', 'Checking…'],
  ['Cómo llegar', 'Get directions'],
  [
    'No pudimos abrir el mapa. Buscá la dirección en tu app de mapas.',
    'We couldn’t open the map. Search for the address in your maps app.',
  ],
  ['Sin plan', 'No plan'],
  ['Vigencia sin verificar', 'Status unverified'],
  ['Membresía activa', 'Active membership'],
  ['Sin membresía vigente', 'No active membership'],
  ['Última verificación ·', 'Last verified ·'],
  ['Fin del ciclo ·', 'Cycle ends ·'],
  ['Consultá los planes disponibles.', 'See available plans.'],
  ['Beneficios del barrio', 'Neighborhood perks'],
  ['Registrar llegada · Demo', 'Check in · Demo'],
  [
    'Mostrá el código en recepción. Sirve una sola vez y no abre puertas.',
    'Show this code at the front desk. It works once and won’t unlock doors.',
  ],
  ['No tenés reservas confirmadas para hoy.', 'You have no confirmed bookings today.'],
  ['Llegada registrada ·', 'Checked in ·'],
  ['Reserva finalizada', 'Booking ended'],
  ['QR de llegada de prueba', 'Demo check-in QR code'],
  ['Vence a las', 'Expires at'],
  ['h. Para probarlo, copiá el código en Recepción.', 'h. To test it, copy the code into Front desk.'],
  ['Ocultar código', 'Hide code'],
  ['Renovar QR', 'Refresh QR code'],
  ['Generar QR de prueba', 'Generate demo QR code'],
  ['Código generado.', 'Code generated.'],
  ['Salas', 'Rooms'],
  ['Llegadas', 'Check-ins'],
  ['Actividad', 'Activity'],
  [
    'Solo el equipo de recepción puede consultar esta sección.',
    'Only front desk staff can view this section.',
  ],
  ['Conectate para verificar tu acceso a recepción.', 'Connect to verify your front desk access.'],
  ['Actualizar datos', 'Refresh data'],
  ['No hay solicitudes.', 'No requests.'],
  ['No hay eventos.', 'No events.'],
  ['No hay actividad.', 'No activity.'],
  ['Código del QR de prueba', 'Demo QR code'],
  ['Registrar llegada', 'Check in'],
  ['Llegada registrada.', 'Checked in.'],
  ['Llegó', 'Checked in'],
  ['Confirmada', 'Confirmed'],
  ['Invitados ·', 'Guests ·'],
  ['Buscar por nombre, fecha, sala o referencia', 'Search by name, date, room or reference'],
  ['No hay reservas que coincidan.', 'No matching bookings.'],
  ['Créditos personales a sumar o restar', 'Personal credits to add or subtract'],
  ['+1 o -1', '+1 or -1'],
  ['Motivo del ajuste', 'Reason for adjustment'],
  ['Aplicar ajuste a', 'Apply adjustment to'],
  ['Ajuste registrado.', 'Adjustment recorded.'],
  ['Ajustar créditos', 'Adjust credits'],
  ['Evento', 'Event'],
  ['Reporte', 'Report'],
  ['Consulta', 'Inquiry'],
  ['Aprobar', 'Approve'],
  ['Solicitud aprobada.', 'Request approved.'],
  ['Rechazar', 'Decline'],
  ['Solicitud rechazada.', 'Request declined.'],
  ['Sin inscripciones.', 'No registrations.'],
  ['Nuevo cupo total', 'New total capacity'],
  ['Cambiar cupo', 'Change capacity'],
  ['Cupo actualizado.', 'Capacity updated.'],
  ['No hay salas en esta sede.', 'No rooms at this location.'],
  ['Bloquear sala', 'Block room'],
  ['Fecha (AAAA-MM-DD)', 'Date (YYYY-MM-DD)'],
  ['Inicio (HH:mm)', 'Start (HH:mm)'],
  ['Duración en minutos', 'Duration in minutes'],
  ['Motivo', 'Reason'],
  ['Se cancelarán estas reservas con reintegro', 'These bookings will be canceled and refunded'],
  ['No hay reservas afectadas.', 'No bookings affected.'],
  ['Cancelar reservas y bloquear', 'Cancel bookings and block room'],
  ['Sala bloqueada.', 'Room blocked.'],
  ['Volver a editar', 'Back to editing'],
  ['Revisar bloqueo', 'Review block'],
  ['Quitar bloqueo', 'Remove block'],
  ['Bloqueo eliminado.', 'Block removed.'],
  ['Lugar confirmado', 'Spot confirmed'],
  ['En espera · Puesto', 'Waitlisted · Position'],
  ['En espera', 'Waitlisted'],
  ['Lugar disponible', 'Spot available'],
  ['hasta las', 'until'],
  ['Venció la oferta', 'Offer expired'],
  ['Inscripción cancelada', 'Registration canceled'],
  ['Actualizá los datos y volvé a intentar.', 'Refresh and try again.'],
  ['Sin conexión. Volvé a conectarte para continuar.', 'Offline. Reconnect to continue.'],
  ['Actualizando…', 'Updating…'],
  ['No pudimos actualizar los datos. Volvé a intentar.', 'We couldn’t refresh the data. Try again.'],
  ['Cerrar', 'Close'],
  ['Cambiar día', 'Change day'],
  ['Hoy', 'Today'],
  ['Cómo llegar a', 'Directions to'],
  [
    'No se pudo abrir el mapa. Usá la dirección de arriba.',
    'We couldn’t open the map. Use the address above.',
  ],
  ['TU', 'YOUR'],
  ['HOY EN', 'TODAY AT'],
  ['Escritorio fijo', 'Dedicated desk'],
  ['Escritorio flexible', 'Flex desk'],
  ['Ver detalle de la reserva', 'View booking details'],
  ['Confirmado', 'Confirmed'],
  ['Ver movimientos', 'View activity'],
  ['EQUIPO', 'TEAM'],
  ['MI PLAN ·', 'MY PLAN ·'],
  ['Día de prueba ·', 'Trial day ·'],
  ['Pedido en revisión', 'Request under review'],
  ['Tenés un lugar para aceptar', 'A spot is ready to accept'],
  ['En lista de espera', 'On the waitlist'],
  ['Lista de espera', 'Waitlist'],
  ['Queda 1 lugar', '1 spot left'],
  ['Quedan', 'Remaining'],
  ['[ EN LA TERRAZA ]', '[ ON THE TERRACE ]'],
  ['ASADO', 'BBQ'],
  ['Tu reserva', 'Your booking'],
  ['Bloqueada', 'Blocked'],
  ['Ocupada', 'Booked'],
  ['Sin reservas', 'No bookings'],
  ['Ver horarios', 'View times'],
  ['[ SALAS EN HUMBOLDT ]', '[ ROOMS AT HUMBOLDT ]'],
  ['Ver tu reserva', 'View your booking'],
  ['Buscar sala en Humboldt', 'Find a room at Humboldt'],
  ['pers. ·', 'people ·'],
  [
    'Ilustración ficticia · Elegí una sala para ver horarios.',
    'Sample illustration · Choose a room to see available times.',
  ],
  ['Reservar otra sala', 'Book another room'],
  ['Reservar sala', 'Book a room'],
  ['¿Dónde trabajás', 'Where are you working'],
  ['Comprar pase diario', 'Buy a day pass'],
  ['Buscar escritorio', 'Find a desk'],
  ['Más temprano', 'Earlier'],
  ['Reservar', 'Book'],
  ['Cuenta', 'Account'],
  [
    'Huerta. Demo independiente · Datos ficticios. Abrir controles de demo',
    'Huerta. Independent demo · Fictional data. Open demo controls',
  ],
  ['Cambiar escritorio', 'Change desk'],
  ['Reservar escritorio', 'Book a desk'],
  ['Mi plan ·', 'My plan ·'],
  ['Tu plan cubre lunes y viernes.', 'Your plan covers Mondays and Fridays.'],
  ['El pase diario es de lunes a viernes.', 'Day passes are valid Monday through Friday.'],
  ['Ver el', 'View'],
  ['Cuenta de equipo', 'Team account'],
  ['Pago de prueba', 'Demo payment'],
  ['Tu puesto fijo', 'Your dedicated desk'],
  ['Sector flexible', 'Flex area'],
  ['Tu puesto está en', 'Your desk is at'],
  ['. Podés reservar salas en las otras sedes.', '. You can book rooms at other locations.'],
  [
    'Reservás un lugar en el sector. Elegís el escritorio al llegar.',
    'Reserve a spot in the flex area. Choose your desk when you arrive.',
  ],
  ['Te registraste en', 'You signed up at'],
  ['. Tu plan permite rotar entre sedes.', '. Your plan lets you switch locations.'],
  ['Elegir', 'Choose'],
  ['Disponibles ·', 'Available ·'],
  ['Ya tenés escritorio en', 'You already have a desk at'],
  [
    'ese día. Revisá esa reserva antes de elegir otro lugar.',
    'that day. Review that booking before choosing another spot.',
  ],
  ['Ver reserva vigente', 'View current booking'],
  ['Consultando…', 'Checking…'],
  ['Revisar reserva', 'Review booking'],
  ['Ver planes y día de prueba', 'View plans and trial day'],
  ['Guardar en calendario', 'Save to calendar'],
  ['Avisarme 10 minutos antes', 'Remind me 10 minutes before'],
  ['Compartir indicaciones', 'Share directions'],
  ['Ingreso registrado en recepción.', 'Checked in at the front desk.'],
  ['Código de recepción · Demo', 'Front desk code · Demo'],
  ['Un solo uso. Vence a las', 'Single use. Expires at'],
  ['h. No abre puertas.', 'h. Won’t unlock doors.'],
  ['Mostrar código de recepción', 'Show front desk code'],
  [
    'El ingreso es con recepción abierta. Solo registramos el nombre en la demo.',
    'Guests can enter during front desk hours. The demo only records their name.',
  ],
  ['Nombre del invitado', 'Guest name'],
  ['Nombre', 'Name'],
  ['Registrar invitado', 'Register guest'],
  ['Agregar invitado', 'Add guest'],
  ['¿Cancelar la reserva?', 'Cancel this booking?'],
  ['Esta reserva no consumió días ni créditos.', 'This booking used no days or credits.'],
  [
    'La devolución de prueba queda pendiente hasta que se procese.',
    'The demo refund will stay pending until processed.',
  ],
  ['Cancelar reserva', 'Cancel booking'],
  ['Mantener reserva', 'Keep booking'],
  [
    'La reserva o el horario cambió. Volvé a revisar el reintegro.',
    'The booking or time changed. Review the refund again.',
  ],
  ['Reserva cancelada', 'Booking canceled'],
  ['Reserva actualizada', 'Booking updated'],
  ['Reserva confirmada', 'Booking confirmed'],
  ['· Hasta', '· Up to'],
  ['Pantalla', 'Screen'],
  ['Sin pantalla', 'No screen'],
  ['Videollamada a consultar', 'Ask about video calls'],
  ['Videollamada', 'Video calls'],
  ['Sin videollamada', 'No video calls'],
  ['Consumo ·', 'Used ·'],
  ['Incluido en tu plan', 'Included in your plan'],
  ['Devolución pendiente ·', 'Refund pending ·'],
  ['Simular devolución', 'Simulate refund'],
  ['Reintegro ·', 'Refund ·'],
  ['Sin reintegro', 'No refund'],
  ['Saldo actual ·', 'Current balance ·'],
  [
    'Si compartiste una copia, avisá del cambio y revisá el calendario externo.',
    'If you shared a copy, let others know about the change and check your external calendar.',
  ],
  ['Volver a Hoy', 'Back to Today'],
  ['Cambiar reserva', 'Change booking'],
  ['Para cambiar la reserva, elegí la cuenta', 'To change your booking, select the account'],
  ['Tu visita a', 'Your visit to'],
  ['Elegí una fecha hasta el', 'Choose a date through'],
  ['Cerrar búsqueda', 'Close search'],
  ['Buscar con una frase', 'Search in Spanish'],
  [
    'Por ejemplo, “Mañana en Dorrego a las 15 para cuatro con pantalla”. Completamos el resto con tus filtros.',
    'Try “Mañana en Dorrego a las 15 para cuatro con pantalla”. We’ll use your filters for the rest.',
  ],
  ['Describí la sala y el horario', 'Describe the room and time in Spanish'],
  ['Revisá la búsqueda', 'Review your search'],
  ['Lo antes posible', 'As soon as possible'],
  ['Aplicar filtros', 'Apply filters'],
  ['Revisar búsqueda', 'Review search'],
  ['Inicio', 'Start'],
  ['Elegir horario', 'Choose a time'],
  ['Media hora antes', '30 minutes earlier'],
  ['. Elegir horario', '. Choose a time'],
  ['Media hora después', '30 minutes later'],
  ['Dos horas antes', 'Two hours earlier'],
  ['Dos horas después', 'Two hours later'],
  ['Consultando salas…', 'Checking rooms…'],
  ['No hay salas disponibles con estos filtros.', 'No rooms are available with these filters.'],
  ['Ver precio', 'View price'],
  ['Calculando el total…', 'Calculating total…'],
  ['Probar otro horario', 'Try a different time'],
  ['Cambiar sala', 'Change room'],
  ['Tu reserva de', 'Your booking for'],
  ['sigue vigente hasta que confirmes el cambio.', 'stays active until you confirm the change.'],
  ['Minutos', 'Minutes'],
  [
    'No encontramos un horario para ese día. Probá con otra fecha o sede.',
    'No times available that day. Try a different date or location.',
  ],
  [
    'Tenés acceso 24 h. Tus visitas ingresan con recepción abierta.',
    'You have 24-hour access. Guests can enter during front desk hours.',
  ],
  ['Tu ingreso requiere recepción abierta.', 'You can enter during front desk hours.'],
  ['Hoy,', 'Today,'],
  ['También vas a', 'You’re also going to'],
  ['Total de prueba ·', 'Demo total ·'],
  ['Sin consumo adicional', 'No extra charge'],
  ['Usás', 'You’ll use'],
  ['Recuperás', 'You’ll get back'],
  ['Se ocupó la sala de las', 'The room was booked for'],
  ['Tu saldo no cambió. Tenés', 'Your balance hasn’t changed. You have'],
  ['Se mantiene', 'Still booked'],
  ['· Pantalla', '· Screen'],
  ['· Videollamada', '· Video calls'],
  ['Editar búsqueda', 'Edit search'],
  ['Revisá el cambio', 'Review change'],
  ['Revisá tu reserva', 'Review your booking'],
  ['Reemplaza tu reserva', 'Replaces your booking'],
  [
    'El cambio se hace al confirmar. Si falla, conservás la reserva anterior.',
    'The change takes effect when you confirm. If it fails, you keep your previous booking.',
  ],
  ['Equipo ·', 'Team ·'],
  ['Pases', 'Passes'],
  ['Cuenta personal ·', 'Personal account ·'],
  ['Total de la nueva reserva ·', 'New booking total ·'],
  ['No se descuenta un día de escritorio.', 'This won’t use a desk day.'],
  [
    'La reserva original cambió. Revisá el estado actual.',
    'The original booking changed. Check its current status.',
  ],
  ['Consultar mi agenda', 'Check my schedule'],
  [
    'Pago pendiente. La reserva todavía no se confirmó.',
    'Payment pending. Your booking hasn’t been confirmed yet.',
  ],
  ['Hay una devolución pendiente.', 'A refund is pending.'],
  ['Simular aprobación', 'Simulate approval'],
  ['Ver mi plan', 'View my plan'],
  [
    'La cotización venció. Revisá el costo antes de confirmar.',
    'This quote expired. Review the cost before confirming.',
  ],
  ['Volver a cotizar', 'Get a new quote'],
  ['Pago rechazado. No se confirmó la reserva.', 'Payment declined. Your booking wasn’t confirmed.'],
  ['Confirmar cambio', 'Confirm change'],
  ['Simular pago de', 'Simulate payment of'],
  ['Confirmar por', 'Confirm for'],
  ['Confirmar reserva', 'Confirm booking'],
  ['Ejemplo · No se cobra dinero real.', 'Example · No real charges.'],
  ['Simular pago pendiente', 'Simulate pending payment'],
  ['Simular rechazo', 'Simulate declined payment'],
  ['Editar selección', 'Edit selection'],
  [
    'Simulación activa. Tocá confirmar para comprobar el resultado.',
    'Simulation active. Tap confirm to check the result.',
  ],
  ['Simular que se ocupó', 'Simulate a booking conflict'],
  ['Restar', 'Decrease'],
  ['Sumar', 'Increase'],
  ['Hoy ·', 'Today ·'],
  ['Días anteriores', 'Previous days'],
  ['Días siguientes', 'Next days'],
  ['Elegí una sola sede por búsqueda.', 'Choose one location per search.'],
  [
    'Revisá la fecha. Usá día/mes y elegí desde hoy.',
    'Check the date. Use day/month and choose today or later.',
  ],
  ['Indicá de 1 a 99 personas.', 'Enter 1 to 99 people.'],
  [
    'Elegí un horario cada 15 minutos, por ejemplo 15:30.',
    'Choose a time in 15-minute increments, such as 15:30.',
  ],
  ['Revisá la hora de fin.', 'Check the end time.'],
  [
    'Elegí una duración de 30 a 480 minutos, en bloques de media hora.',
    'Choose 30 to 480 minutes in half-hour increments.',
  ],
  ['Probá con “Mañana a las 15 para cuatro en Humboldt”.', 'Try “Mañana a las 15 para cuatro en Humboldt”.'],
  ['Si cancelás ahora, recuperás', 'If you cancel now, you’ll get back'],
  ['Si cancelás ahora, no hay reintegro.', 'No refund if you cancel now.'],
  ['Sala', 'Room'],
  ['Puesto fijo', 'Dedicated desk'],
  ['No pudimos verificar los datos. Volvé a intentar.', 'We couldn’t verify the details. Try again.'],
  ['No encontramos tu reserva original.', 'We couldn’t find your original booking.'],
  ['Lugar ofrecido ·', 'Spot offered ·'],
  ['El ciclo de la demo termina el 31 de diciembre.', 'The demo cycle ends December 31.'],
  ['Oferta vencida ·', 'Offer expired ·'],
  ['El evento ya empezó.', 'The event has already started.'],
  ['Todavía no te anotaste.', 'You haven’t signed up yet.'],
  ['Ya no tenés una oferta vigente.', 'Your offer is no longer active.'],
  ['Este pedido ya se resolvió.', 'This request has already been resolved.'],
  ['La visita ya tiene una prueba aprobada.', 'This visitor already has an approved trial.'],
  [
    'Resolvé las reservas afectadas antes de bloquear:',
    'Resolve affected bookings before blocking the room:',
  ],
  ['La lista de reservas cambió.', 'The booking list changed.'],
  ['Bloqueo ·', 'Block ·'],
  ['Código inválido o vencido.', 'Invalid or expired code.'],
  ['Pedí un código nuevo.', 'Request a new code.'],
  ['Ingreso ·', 'Check-in ·'],
  ['Revisá la reserva actualizada.', 'Review the updated booking.'],
  ['Hay más lugares comprometidos.', 'More spots are already reserved.'],
  ['Cupo ·', 'Capacity ·'],
  ['Ya tenés una prueba aprobada.', 'You already have an approved trial.'],
  ['Solicitud ·', 'Request ·'],
  ['Fin del bloqueo ·', 'Block ended ·'],
  ['Ajuste ·', 'Adjustment ·'],
  ['Revisá la cantidad de invitados.', 'Check the guest count.'],
  ['Tus invitados necesitan recepción abierta.', 'Guests can enter during front desk hours.'],
  ['Invitación ·', 'Invitation ·'],
  ['El código se habilita el día de tu reserva.', 'The code becomes available on the day of your booking.'],
  ['No quedan tantos pases para asignar.', 'There aren’t enough passes left to assign.'],
  ['Asignación de pases', 'Pass allocation'],
  ['Acción desconocida.', 'Unknown action.'],
  ['Se ocupó la sala. Elegí otra sala u otro horario.', 'That room was booked. Choose another room or time.'],
  [
    'Ya tenés escritorio ese día. Cambiá la reserva vigente.',
    'You already have a desk that day. Change your existing booking.',
  ],
  ['Ya no quedan escritorios. Elegí otra sede.', 'No desks left. Choose another location.'],
  ['La reserva cambió. Volvé a abrir el detalle.', 'Your booking changed. Reopen the details.'],
  [
    'No se puede cambiar esta reserva. Consultá a recepción.',
    'This booking can’t be changed. Contact the front desk.',
  ],
  ['créditos y necesitás', 'credits and need'],
  ['No te quedan días. Elegí un pase diario.', 'You’re out of days. Choose a day pass.'],
  ['Pedí más pases a tu equipo.', 'Ask your team for more passes.'],
  ['Cambio ·', 'Change ·'],
  ['Cambio de sede ·', 'Location change ·'],
  [
    'Esta cotización ya se usó. Consultá tu agenda.',
    'This quote has already been used. Check your schedule.',
  ],
  ['La cotización venció. Volvé a consultar.', 'This quote expired. Get a new one.'],
  ['Cambió el costo. Volvé a consultar.', 'The cost changed. Get a new quote.'],
  ['Falta confirmar el pago de prueba.', 'Demo payment awaiting confirmation.'],
  ['La reserva cambió. Revisá el detalle.', 'Your booking changed. Check the details.'],
  ['La reserva ya terminó.', 'The booking has already ended.'],
  ['Cancelación ·', 'Cancellation ·'],
  ['Devolución de prueba ·', 'Demo refund ·'],
  ['Pago sin reserva ·', 'Payment without a booking ·'],
  ['Cobro sin reserva ·', 'Charge without a booking ·'],
  ['Revisá los datos e intentá de nuevo.', 'Check the details and try again.'],
  ['No tenés acceso a esta operación.', 'You don’t have permission to do this.'],
  ['Equipo de demo', 'Demo team'],
  [
    'Ejemplo · Antes del inicio recuperás el total. Una vez que empieza, no hay reintegro.',
    'Example · Full refund before the start time. No refund once the booking starts.',
  ],
  ['Lun a vie 8–20 h · Sáb 9–18 h', 'Mon–Fri 8–20 h · Sat 9–18 h'],
  ['Lun a vie 8–20 h', 'Mon–Fri 8–20 h'],
  ['Lun a vie 8–19 h', 'Mon–Fri 8–19 h'],
  ['Mesa redonda', 'Round table'],
  ['Planta baja, sin escalones', 'Ground floor, step-free access'],
  ['Mesa rectangular', 'Rectangular table'],
  ['Ascensor disponible', 'Elevator available'],
  ['Planta baja', 'Ground floor'],
  ['Mesa ovalada', 'Oval table'],
  ['Elegí una fecha de diciembre de 2026.', 'Choose a date in December 2026.'],
  ['La sede está cerrada por feriado.', 'This location is closed for the holiday.'],
  ['Elegí una sede vigente.', 'Choose an active location.'],
  ['Elegí una sala.', 'Choose a room.'],
  ['Elegí un día a partir de hoy.', 'Choose today or a later date.'],
  ['Elegí un pase diario o pedí un día de prueba.', 'Choose a day pass or request a trial day.'],
  [
    'Tu plan cubre lunes y viernes. Elegí el próximo lunes o viernes.',
    'Your plan covers Mondays and Fridays. Choose next Monday or Friday.',
  ],
  ['Tu puesto fijo está en', 'Your dedicated desk is at'],
  ['No hay escritorios disponibles ese día.', 'No desks available that day.'],
  ['Ya terminó la jornada.', 'The workday has ended.'],
  [
    'Elegí entre 30 minutos y 8 horas, en bloques de media hora.',
    'Choose 30 minutes to 8 hours in half-hour increments.',
  ],
  ['Elegí un horario más tarde.', 'Choose a later time.'],
  [
    'Recepción está cerrada. Solo pueden ingresar socios habilitados.',
    'The front desk is closed. Only authorized members can enter.',
  ],
  ['La sala no cumple los requisitos.', 'This room doesn’t meet your requirements.'],
  ['Recepción Humboldt', 'Humboldt front desk'],
  ['Asado en Humboldt', 'BBQ at Humboldt'],
  ['Equipo de Humboldt', 'Humboldt team'],
  ['Terraza con ascensor', 'Terrace with elevator access'],
  [
    'Un lugar por persona. La primera persona en espera tiene 10 minutos para aceptar.',
    'One spot per person. The first person on the waitlist has 10 minutes to accept.',
  ],
  ['Charla de ilustración', 'Illustration talk'],
  ['Equipo de Dorrego', 'Dorrego team'],
  ['Un lugar por persona.', 'One spot per person.'],
  ['Inicio del ciclo ·', 'Cycle starts ·'],
  ['Asignación inicial', 'Initial allocation'],
  ['Escritorio · Humboldt', 'Desk · Humboldt'],
  ['Primera visita', 'First visit'],
  ['No disponible', 'Unavailable'],
  ['· Ficticio', '· Fictional'],
  [
    'Mostrá tu carnet vigente para pedir un 10 % de descuento en café.',
    'Show your active membership card for 10% off coffee.',
  ],
  ['Volvé a revisar tu selección', 'Review your selection again'],
  ['Necesitamos consultar el costo de nuevo.', 'We need to check the cost again.'],
  ['pase', 'pass'],
  ['pases', 'passes'],
  ['persona', 'person'],
  ['personas', 'people'],
  ['de', 'of'],
  ['hoy', 'today'],
  ['Salas en las tres sedes', 'Rooms at all three locations'],
  ['Simular reintegro', 'Simulate refund'],
  ['Ver detalle', 'View details'],
  ['Agregar al calendario', 'Add to calendar'],
  ['Reservar una sala', 'Book a room'],
  ['¿Dónde trabajás hoy?', 'Where are you working today?'],
  ['Idioma', 'Language'],
  ['Español', 'Spanish'],
  ['Inglés', 'English'],
  ['Abrir controles de demo', 'Open demo controls'],
  ['Ejemplo', 'Example'],
  ['Fecha solicitada (DD/MM/AAAA)', 'Requested date (DD/MM/YYYY)'],
  ['Fecha de cambio solicitada (DD/MM/AAAA)', 'Requested change date (DD/MM/YYYY)'],
  ['Para cambiar la reserva, elegí la cuenta de equipo.', 'To change your booking, select the team account.'],
  [
    'Para cambiar la reserva, elegí la cuenta personal.',
    'To change your booking, select your personal account.',
  ],
])

const weekdays = [
  ['lunes', 'Monday'],
  ['martes', 'Tuesday'],
  ['miércoles', 'Wednesday'],
  ['jueves', 'Thursday'],
  ['viernes', 'Friday'],
  ['sábado', 'Saturday'],
  ['domingo', 'Sunday'],
]
for (const [day, name] of weekdays) {
  labels.set(day, name)
  labels.set(day.toUpperCase(), name.toUpperCase())
  labels.set(day.slice(0, 3), name.slice(0, 3))
  labels.set(day.slice(0, 3).toUpperCase(), name.slice(0, 3).toUpperCase())
  labels.set(day.toUpperCase() + ' EN', name.toUpperCase() + ' AT')
  labels.set('el ' + day, 'on ' + name)
  labels.set('¿Dónde trabajás el ' + day + '?', 'Where are you working on ' + name + '?')
}

const months = new Map([
  ['enero', 'January'],
  ['febrero', 'February'],
  ['marzo', 'March'],
  ['abril', 'April'],
  ['mayo', 'May'],
  ['junio', 'June'],
  ['julio', 'July'],
  ['agosto', 'August'],
  ['septiembre', 'September'],
  ['octubre', 'October'],
  ['noviembre', 'November'],
  ['diciembre', 'December'],
])

// Dates are civil dates at the venue. Never parse them in the device time zone.
function calendarDate(value: string): string | undefined {
  const long =
    /^(?:(lunes|martes|miércoles|jueves|viernes|sábado|domingo),? )?(\d{1,2}) de ([a-z]+)(?: de (\d{4}))?$/i.exec(
      value,
    )
  if (long) {
    const [, weekday, day, month, year] = long
    const name = months.get(month.toLowerCase())
    if (!name) return
    return (
      (weekday ? labels.get(weekday.toLowerCase()) + ', ' : '') + name + ' ' + day + (year ? ', ' + year : '')
    )
  }
  const short =
    /^(lun|mar|mié|jue|vie|sáb|dom|hoy)\.?,? (\d{1,2})(?: (ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic)\.?)?$/i.exec(
      value,
    )
  if (short) {
    const [, weekday, day, month] = short
    const name = labels.get(weekday.toLowerCase() === 'hoy' ? 'Hoy' : weekday.toLowerCase())
    const abbreviated =
      month &&
      Array.from(months)
        .find(([key]) => key.startsWith(month.toLowerCase()))?.[1]
        .slice(0, 3)
    const result = name + (abbreviated ? ', ' + abbreviated : '') + ' ' + day
    return value === value.toUpperCase() ? result.toUpperCase() : result
  }
}

function quantity(value: string): string | undefined {
  const count =
    /^([+−-]?\d+ )?(?:(de) (\d+)(?: |$))?(días?|créditos?|pases?|personas?|pers\.)?( disponibles| por mes| de equipo)?$/.exec(
      value,
    )
  if (!count || (!count[2] && !count[4])) return
  const [, amount, of, total, unit, suffix] = count
  return (
    (amount ?? '') +
    (of ? 'of ' + total + (unit ? ' ' : '') : '') +
    (unit === 'pers.' ? 'people' : (labels.get(unit) ?? '')) +
    (suffix === ' disponibles' ? ' available' : suffix ? ' ' + labels.get(suffix.trim()) : '')
  )
}

// Quote prices can combine units and ARS. Keep every sign, decimal and currency symbol.
function price(value: string): string | undefined {
  const parts = value
    .split(' + ')
    .map((part) => (/^(?:ARS\s*)?\$\s*[\d.,]+$/.test(part) ? part : quantity(part)))
  if (parts.every(Boolean)) return parts.join(' + ')
}

function phrase(value: string): string | undefined {
  const known = labels.get(value) ?? quantity(value) ?? calendarDate(value)
  if (known) return known

  const hours = /^Recepción · (Lun a vie 8–(?:19|20) h(?: · Sáb 9–18 h)?)\. (.+)$/.exec(value)
  if (hours && labels.has(hours[2]))
    return 'Front desk · ' + labels.get(hours[1]) + '. ' + labels.get(hours[2])
  const reference =
    /^(Referencia|Reserva|Orden|Reintegro ·|Devolución de prueba ·|Cobro sin reserva ·) ([a-f0-9-]{36})$/.exec(
      value,
    )
  if (reference) return labels.get(reference[1]) + ' ' + reference[2]
  const oldBooking =
    /^(Se mantiene )?(Sala (?:Patio|Taller|Jardín|Río)|Escritorio flexible|Puesto fijo|Pase diario) · (.+), ([\d:]+ a [\d:]+ h)(\.?)$/.exec(
      value,
    )
  if (oldBooking) {
    const [, keep, resource, day, time, end] = oldBooking
    const translated = calendarDate(day)
    if (translated)
      return (
        (keep ? 'Still booked: ' : '') +
        (labels.get(resource) ?? resource) +
        ' · ' +
        translated +
        ', ' +
        phrase(time) +
        end
      )
  }

  const amount =
    /^(Confirmar por|Simular pago de|Si cancelás ahora, recuperás|Usás|Recuperás|Tu saldo no cambió\. Tenés) (.+?)(?:\. Te quedan? (\d+))?(\.?)$/.exec(
      value,
    )
  if (amount) {
    const [, action, cost, remaining, stop] = amount
    const translated = price(cost)
    if (translated)
      return (
        labels.get(action) +
        ' ' +
        translated +
        (remaining ? '. You’ll have ' + remaining + ' left' : '') +
        stop
      )
  }

  const date = /^(Ver el|Venció el|Hasta el|Elegí una fecha hasta el) (.+?)(\.?)$/.exec(value)
  if (date) {
    const translated = calendarDate(date[2])
    if (translated) return labels.get(date[1]) + ' ' + translated + date[3]
  }

  const span = /^(Hoy, )?(\d{1,2}(?::\d{2})?) a (\d{1,2}(?::\d{2})?) h$/.exec(value)
  if (span) return (span[1] ? 'Today, ' : '') + span[2] + ' to ' + span[3] + ' h'
  const capacity = /^Hasta (\d+ personas?)$/.exec(value)
  if (capacity) return 'Up to ' + quantity(capacity[1])
  const plan = /^(Pedir cambio a|Consultar por) (LV|4D|8D|12D|Flex|Desk)$/.exec(value)
  if (plan) return labels.get(plan[1]) + ' ' + plan[2]
  const framed = /^(\[ )(.+)( \])$/.exec(value)
  if (framed) {
    const day = calendarDate(framed[2])
    if (day) return framed[1] + day + framed[3]
  }
  const withPrice = /^(\$\s*[\d.,]+) \+ IVA por mes$/.exec(value)
  if (withPrice) return withPrice[1] + ' + VAT per month'
  for (const [pattern, replacement] of messages) {
    if (pattern.test(value)) return value.replace(pattern, replacement)
  }
}

// Only match complete UI messages. Interpolated names and IDs are opaque.
const messages: [RegExp, string][] = [
  [
    /^(Sala (?:Patio|Taller|Jardín|Río)) no está disponible con estos filtros\.$/,
    '$1 is unavailable with these filters.',
  ],
  [/^Inicio ([\d:]+)\. Elegir horario$/, 'Start $1. Choose a time'],
  [/^Restar personas$/, 'Decrease people'],
  [/^Sumar personas$/, 'Increase people'],
  [/^Restar minutos$/, 'Decrease minutes'],
  [/^Sumar minutos$/, 'Increase minutes'],
  [/^Se ocupó la sala de las (\d{1,2}(?::\d\d)?)\.$/, 'The room at $1 was just booked.'],
  [/^Tenés (\d+) créditos y necesitás (\d+)\.$/, 'You have $1 credits and need $2.'],
  [/^Sin consumo adicional\. Te quedan? (\d+)$/, 'No extra charge. You’ll have $1 left'],
  [
    /^Tu reserva de ([\d:]+) a ([\d:]+) h sigue vigente hasta que confirmes el cambio\.$/,
    'Your $1 to $2 h booking stays active until you confirm the change.',
  ],
  [
    /^Tu puesto está en (Dorrego|Humboldt|Puerto Retiro)\. Podés reservar salas en las otras sedes\.$/,
    'Your desk is at $1. You can book rooms at other locations.',
  ],
  [
    /^Te registraste en (Dorrego|Humboldt|Puerto Retiro)\. Tu plan permite rotar entre sedes\.$/,
    'You signed up at $1. Your plan lets you switch locations.',
  ],
  [
    /^Ya tenés escritorio en (Dorrego|Humboldt|Puerto Retiro) ese día\. Revisá esa reserva antes de elegir otro lugar\.$/,
    'You already have a desk at $1 that day. Review that booking before choosing another spot.',
  ],
  [/^También vas a (Dorrego|Humboldt|Puerto Retiro)$/, 'You’re also going to $1'],
  [/^Elegir (Dorrego|Humboldt|Puerto Retiro)$/, 'Choose $1'],
  [/^Quedan (\d+) lugares$/, '$1 spots left'],
  [/^(\d+) lugares libres$/, '$1 spots left'],
  [/^(\d+) en revisión$/, '$1 under review'],
  [/^En espera · Puesto (\d+)$/, 'Waitlisted · Position $1'],
  [/^Lugar disponible hasta las ([\d:]+)$/, 'Spot available until $1'],
  [/^Cupo de (\d+) · (\d+) libres · (\d+) en espera$/, 'Capacity $1 · $2 available · $3 on the waitlist'],
  [/^Organiza (?:Equipo de )?(Humboldt|Dorrego)$/, 'Hosted by the $1 team'],
  [/^Cuenta personal · (.+)$/, 'Personal account · $1'],
  [/^Equipo · (.+)$/, 'Team · $1'],
  [/^Invitados · (.+)$/, 'Guests · $1'],
  [/^Aplicar ajuste a (.+)$/, 'Apply adjustment to $1'],
  [/^Podés preguntarle sobre (.+)\.$/, 'Ask them about $1.'],
  [/^Sin conexión · Agenda guardada ([\d/,: ]+)$/, 'Offline · Schedule saved $1'],
  [
    /^Vence a las ([\d:]+) h\. Para probarlo, copiá el código en Recepción\.$/,
    'Expires at $1 h. To test it, copy the code into Front desk.',
  ],
  [
    /^Un solo uso\. Vence a las ([\d:]+) h\. No abre puertas\.$/,
    'Single use. Expires at $1 h. Won’t unlock doors.',
  ],
]

export function english(text: string): string {
  const value = text.trim()
  if (!value) return text
  let result = phrase(value)
  const activity =
    /^([^\n]+)\n([^\n]+)\n((?:Humboldt|Dorrego|Puerto Retiro) · .+ · (?:Ver reserva|Cancelada)|Ver movimiento)$/.exec(
      value,
    )
  if (activity) result = [activity[1], english(activity[2]), english(activity[3])].join('\n')
  if (!result && value.includes(' · ')) {
    // Only combine recognized UI fields, never arbitrary prose or profile text.
    const fields = value
      .split(' · ')
      .map(
        (field) =>
          phrase(field) ??
          (/^(?:LV|4D|8D|12D|Flex|Desk|Humboldt|Dorrego|Puerto Retiro|Sala (?:Patio|Taller|Jardín|Río)|[\d:]+(?:–[\d:]+)?(?: [hH]| min)?|\$\s*[\d.,]+)$/.test(
            field,
          )
            ? field
            : undefined),
      )
    if (fields.every(Boolean)) result = fields.join(' · ')
  }
  if (!result) return text
  const start = text.indexOf(value)
  return text.slice(0, start) + result + text.slice(start + value.length)
}
