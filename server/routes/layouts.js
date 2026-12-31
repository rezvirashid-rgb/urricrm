// Saved views. Each person keeps their own; people who manage settings can share one with everyone.
import express from 'express';
import { listViews, saveView, removeView, standard, setStandard, formFor, formAdmin, saveForm, usualForm, formVersion, webAdmin, saveWeb, usualWeb, webVersion, webPreview } from '../layouts.js';
import { home, tripPreview } from './public.js';
import { packs, exportSetup, previewSetup, applySetup } from '../setups.js';

export const r = express.Router();
r.get('/views/:entity', (req, res) => res.json(listViews(req.user, req.params.entity)));
r.post('/views', (req, res) => res.status(201).json(saveView(req)));
r.put('/views/:id', (req, res) => res.json(saveView(req, req.params.id)));
r.delete('/views/:id', (req, res) => { removeView(req); res.json({ ok: true }); });
r.get('/dashboard-layout', (req, res) => res.json(standard(req.user)));
r.put('/dashboard-layout/:role', (req, res) => { setStandard(req); res.json({ ok: true }); });
r.get('/forms/:entity/mine', (req, res) => res.json({ content: formFor(req.user, req.params.entity) }));
r.get('/forms/:entity', (req, res) => res.json(formAdmin(req.user, req.params.entity, req.query.role)));
r.put('/forms/:entity', (req, res) => res.json(saveForm(req)));
r.post('/forms/:entity/publish', (req, res) => res.json(saveForm(req, { publish: true })));
r.delete('/forms/:entity', (req, res) => { usualForm(req); res.json({ ok: true }); });
r.get('/web-layout/:page', (req, res) => res.json(webAdmin(req.user, req.params.page)));
r.put('/web-layout/:page', (req, res) => res.json(saveWeb(req)));
r.post('/web-layout/:page/publish', (req, res) => res.json(saveWeb(req, { publish: true })));
r.delete('/web-layout/:page', (req, res) => { usualWeb(req); res.json({ ok: true }); });
r.get('/web-layout/:page/preview', (req, res) => { const layout = webPreview(req.user, req.params.page); res.set('Cache-Control', 'no-store'); (req.params.page === 'home' ? home : tripPreview)(req, res, layout); });
r.get('/web-versions/:id', (req, res) => res.json(webVersion(req.user, req.params.id)));
r.get('/setups/packs', (req, res) => res.json(packs(req)));
r.get('/setups/export', (req, res) => res.json(exportSetup(req)));
r.post('/setups/preview', (req, res) => res.json(previewSetup(req)));
r.post('/setups/apply', async (req, res) => res.json(await applySetup(req)));
r.get('/form-versions/:id', (req, res) => res.json(formVersion(req.user, req.params.id)));
