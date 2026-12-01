/** Public, read-only catalog endpoints: color families and lots. */
import { Router } from 'express';
import { sendData, notFound } from '../lib/http.js';
import { publicLot } from '../repositories/catalogRepository.js';
import { publicWorkroom } from '../../shared/workrooms.js';

export function catalogRoutes({ catalog, workrooms }) {
  const router = Router();

  router.get('/catalog', (req, res) => {
    sendData(res, {
      families: catalog.families(),
      lots: catalog.findAllLots().map(publicLot),
      workrooms: workrooms.findAll().map((workroom) => publicWorkroom(workroom, catalog.findLotsByWorkroom(workroom.id).length)),
    });
  });

  router.get('/families', (req, res) => {
    sendData(res, { families: catalog.families() });
  });

  router.get('/lots', (req, res) => {
    const lots = catalog.findAllLots().map(publicLot);
    sendData(res, { lots, total: lots.length });
  });

  router.get('/lots/:id', (req, res) => {
    const lot = catalog.findLotById(req.params.id);
    if (!lot) throw notFound(`No lot has the ID ${req.params.id}.`);
    sendData(res, { lot: publicLot(lot) });
  });

  router.get('/workrooms', (req, res) => {
    sendData(res, { workrooms: workrooms.findAll().map((workroom) => publicWorkroom(workroom, catalog.findLotsByWorkroom(workroom.id).length)) });
  });

  router.get('/workrooms/:id', (req, res) => {
    const workroom = workrooms.findById(req.params.id);
    if (!workroom) throw notFound('That workroom is not listed.');
    const lots = catalog.findLotsByWorkroom(workroom.id).map(publicLot);
    sendData(res, { workroom: publicWorkroom(workroom, lots.length), lots });
  });

  return router;
}
