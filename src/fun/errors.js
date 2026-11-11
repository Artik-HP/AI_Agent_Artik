export class FunError extends Error {}

export const unavailable = () => new FunError("Фан-режим временно недоступен. Попробуй позже; рабочие команды доступны через /work.");
