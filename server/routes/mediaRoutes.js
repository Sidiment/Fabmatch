import { Router } from 'express';
import { notFound } from '../lib/http.js';
import { hasWorkroomScope } from '../middleware/auth.js';

export function mediaRoutes({ uploads, catalog }) {
  const router = Router();
  router.get('/:id', (req, res, next) => {
    const upload = uploads.findById(req.params.id);
    if (!upload) throw notFound('Image not found.');
    const isPublic = upload.purpose === 'fabric' && catalog.isPublishedFabricUpload(upload.id);
    if (!isPublic && !hasWorkroomScope(req.user, upload.workroomId)) throw notFound('Image not found.');
    res.type(upload.mimeType);
    res.set('Cache-Control', isPublic ? 'public, max-age=3600, immutable' : 'private, no-store');
    if (!isPublic) res.vary('Cookie');
    res.sendFile(uploads.filePath(upload), (error) => {
      if (error) next(error.code === 'ENOENT' || error.status === 404 ? notFound('Image not found.') : error);
    });
  });
  return router;
}
