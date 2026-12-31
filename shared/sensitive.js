// What asks for the password again when it was last typed more than a few minutes ago. Paths are under /api.
// The server accepts any capitals, a slash at the end and ids written in other ways, so the patterns do too.
const DOWNLOADS = [/^\/export\//i, /^\/reports\/export\//i, /^\/finance\/export\//i, /^\/pay-runs\/[^/]+\/bank\.csv/i, /^\/backups\/[^/?]+/i, /^\/plan\/export/i, /^\/privacy\/[^/]+\/export/i, /^\/companies\/[^/]+\/spending\.xlsx/i, /^\/(events|departures)\/.*\.xlsx/i, /^\/money\/accounts\/[^?]+\?.*format=/i];
const CHANGES = [/^\/r\/(users|roles|money_accounts)(\/|$)/i, /^\/integrations\//i, /^\/api-keys/i, /^\/settings\/security/i, /^\/privacy\//i, /^\/refunds\/[^/]+\/process/i, /^\/supplier-bills\/[^/]+\/pay/i, /^\/pay-runs\/[^/]+\/pay\/?$/i, /^\/commissions\/[^/]+\/pay/i, /^\/trek-crew\/[^/]+\/pay/i];
const plain = p => { try { return decodeURIComponent(p); } catch { return p; } };
export const sensitive = (method, path, body) => (method === 'GET' || method === 'HEAD' ? DOWNLOADS.some(r => r.test(plain(path))) : CHANGES.some(r => r.test(path)) || /"(bank_details|mobile_wallets)":/.test(JSON.stringify(body ?? {})));
