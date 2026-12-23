// Which agency the current piece of work belongs to.
// Every request, timer and background job runs inside one agency. Data, files, keys and addresses are
// always read through ctx(), so code can never reach another agency by accident: with none selected it stops.
import path from 'node:path';
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';

const store = new AsyncLocalStorage();
let only = null; // one agency on its own computer: always the same one

export const setOnly = c => { only = c; };
export const hasAgency = () => !!(store.getStore() || only);
export function ctx() { const c = store.getStore() || only; if (!c) throw new Error('No agency is selected for this work'); return c; }
export const within = (c, fn) => store.run(c, fn);
// Some libraries call back outside the request that started them (file uploads, form parsing). This keeps the agency.
export const keepAgency = mw => (req, res, next) => mw(req, res, AsyncResource.bind(next));

export const baseUrl = () => ctx().baseUrl;
export const secretKey = () => ctx().key;
export const uploadDir = () => path.join(ctx().dir, 'uploads');
export const backupDir = () => path.join(ctx().dir, 'backups');
