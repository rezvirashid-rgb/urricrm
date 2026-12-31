// Saved views. Each person keeps their own; people who manage settings can share one with everyone.
import express from 'express';
import { listViews, saveView, removeView, standard, setStandard } from '../layouts.js';

export const r = express.Router();
r.get('/views/:entity', (req, res) => res.json(listViews(req.user, req.params.entity)));
r.post('/views', (req, res) => res.status(201).json(saveView(req)));
r.put('/views/:id', (req, res) => res.json(saveView(req, req.params.id)));
r.delete('/views/:id', (req, res) => { removeView(req); res.json({ ok: true }); });
r.get('/dashboard-layout', (req, res) => res.json(standard(req.user)));
r.put('/dashboard-layout/:role', (req, res) => { setStandard(req); res.json({ ok: true }); });
