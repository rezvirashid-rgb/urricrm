// After the trip, for staff: closing trip accounts, claims, offers to unhappy guests and photo albums.
import express from 'express';
import { get, localDate } from '../db.js';
import { need, can, needFeature, bad, must, fetchVisible, canField, canSee, forbidden, notFound } from '../core.js';
import { upload } from '../files.js';
import * as T from '../tripclose.js';
import * as C from '../claims.js';
import * as A from '../after.js';

export const r = express.Router();
const on = needFeature('claims'), bk = (req, id = req.params.id) => fetchVisible(req.user, 'bookings', id, 'Booking');
const figures = (req, _res, next) => next(canField(req.user, 'cost') && canField(req.user, 'margin') ? undefined : forbidden('You cannot see costs and profit'));

r.get('/trip-accounts', on, need('finance'), figures, (req, res) => res.json(T.listAccounts(req.user)));
r.post('/trip-accounts/close-ready', on, need('finance', 'edit'), figures, (req, res) => res.json(T.closeReady(req.user)));
r.get('/bookings/:id/account', on, need('finance'), figures, (req, res) => res.json(T.accountOf(bk(req))));
r.post('/bookings/:id/account/close', on, need('finance', 'edit'), figures, (req, res) => res.json(T.closeAccount(bk(req).id, req.body, req.user)));
r.post('/bookings/:id/account/open', need('finance', 'edit'), figures, (req, res) => res.json(T.reopenAccount(bk(req).id, req.body.reason, req.user)));

const either = action => (req, _res, next) => next(can(req.user, 'feedback', action) || can(req.user, 'finance', action) ? undefined : forbidden());
const cl = req => { const c = must(get('claims', req.params.id), 'Claim'); if (!canSee(req.user, 'bookings', c.booking_id)) throw notFound('Claim'); return c; }, money = need('finance', 'edit');
r.get('/claims', on, either('view'), (req, res) => res.json(C.overview(req.user)));
r.get('/claims/:id', on, either('view'), (req, res) => res.json(C.claimView(cl(req))));
r.post('/claims', on, need('feedback', 'create'), (req, res) => { if (!req.body.booking_id) throw bad('Choose the booking'); bk(req, req.body.booking_id); res.status(201).json(C.startClaim(req.body, { user: req.user })); });
r.put('/claims/:id', on, need('feedback', 'edit'), (req, res) => res.json(C.editClaim(cl(req), req.body, req.user)));
r.post('/claims/:id/papers', on, need('feedback', 'edit'), upload.array('files', 10), (req, res) => res.json(C.addPaper(cl(req), req.files, req.body.paper, { user: req.user })));
r.post('/claims/:id/step', on, need('feedback', 'edit'), (req, res) => res.json(C.moveClaim(cl(req), req.body, req.user)));
r.post('/claims/:id/money', on, either('edit'), (req, res) => { const c = cl(req); if ((req.body.received_by !== 'customer' || c.audience === 'agency') && !can(req.user, 'finance', 'edit')) throw forbidden('Only people with finance access can record money'); res.json(C.claimPaid(c, req.body, req.user)); });
r.post('/claims/:id/pass', on, money, (req, res) => res.json(C.passOn(cl(req), req.body, req.user)));

r.get('/offers', on, need('feedback'), (req, res) => { const l = A.listOffers(), see = x => canSee(req.user, 'bookings', x.booking_id); res.json({ ...l, unhappy: l.unhappy.filter(see), offers: l.offers.filter(see).map(({ token, ...o }) => o) }); });
r.post('/offers', on, need('feedback', 'edit'), (req, res) => { bk(req, req.body.booking_id); res.status(201).json(A.makeOffer(req.body, req.user)); });
const of = req => { const o = must(get('offers', req.params.id), 'Offer'); bk(req, o.booking_id); return o; };
r.post('/offers/:id/withdraw', on, need('feedback', 'edit'), (req, res) => res.json(A.withdrawOffer(of(req).id, req.user)));
r.post('/feedback/:id/no-offer', on, need('feedback', 'edit'), (req, res) => { bk(req, must(get('feedback', req.params.id), 'Feedback').booking_id); res.json(A.noOffer(req.params.id, req.body.note, req.user)); });

const album = req => must(A.albumOf(bk(req)), 'Album');
r.get('/bookings/:id/album', on, need('bookings'), (req, res) => { const a = A.albumOf(bk(req)); res.json(a ? A.albumView(a) : null); });
r.post('/bookings/:id/album', on, need('bookings', 'edit'), (req, res) => { const b = bk(req); if (b.start_date > localDate()) throw bad('The trip has not started yet'); res.json(A.albumView(A.openAlbum(b, req.user))); });
r.post('/bookings/:id/album/photos', on, need('bookings', 'edit'), upload.array('files', 10), (req, res) => res.json(A.addPhotos(album(req), req.files, { user: req.user })));
r.put('/bookings/:id/album', on, need('bookings', 'edit'), (req, res) => res.json(A.setAlbum(album(req), req.body, req.user)));
r.post('/bookings/:id/album/send', on, need('bookings', 'edit'), (req, res) => res.json(A.sendAlbum(album(req), req.user)));
r.delete('/bookings/:id/album/photos/:pid', on, need('bookings', 'edit'), (req, res) => res.json(A.dropPhoto(album(req), req.params.pid, req.user)));
