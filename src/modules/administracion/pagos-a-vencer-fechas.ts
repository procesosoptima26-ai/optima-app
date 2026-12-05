/** Fechas de "Pagos a vencer" (sin pantalla: se prueban solas). */
/** Suma días a una fecha "AAAA-MM-DD" (sin problemas de huso horario). */
export function sumarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
/** El próximo sábado (si hoy es sábado, hoy). */
export function proximoSabado(iso: string): string {
  const dia = new Date(`${iso}T12:00:00Z`).getUTCDay();   // 0 domingo … 6 sábado
  return sumarDias(iso, (6 - dia + 7) % 7);
}
