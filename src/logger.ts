function ts(): string {
  return new Date().toISOString();
}

export const logger = {
  info: (msg: string) => console.log(`[${ts()}] ℹ ${msg}`),
  trade: (msg: string) => console.log(`[${ts()}] 💰 ${msg}`),
  risk: (msg: string) => console.log(`[${ts()}] 🛡 ${msg}`),
  warn: (msg: string) => console.warn(`[${ts()}] ⚠ ${msg}`),
  error: (msg: string) => console.error(`[${ts()}] ✖ ${msg}`),
};
