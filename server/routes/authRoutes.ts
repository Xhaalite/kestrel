import { Router, type NextFunction, type Request, type Response } from 'express';
import { currentSession, login, logout, register } from '../controllers/authController.ts';

const router = Router();
const attemptBuckets = new Map<string, { count: number; resetAt: number }>();
const ATTEMPT_LIMIT = 8;
const WINDOW_MS = 15 * 60 * 1000;
let activeAuthRequests = 0;

function boundPasswordWork(handler: typeof login) {
  return async (req: Request, res: Response) => {
    if (activeAuthRequests >= 4) {
      res.status(429).json({ error: 'Too many active sign-in requests. Please try again later.' });
      return;
    }
    activeAuthRequests++;
    try {
      await handler(req, res);
    } finally {
      activeAuthRequests--;
    }
  };
}

function limitAuthAttempts(req: Request, res: Response, next: NextFunction): void {
  if (attemptBuckets.size >= 10_000) {
    const timestamp = Date.now();
    for (const [key, bucket] of attemptBuckets) {
      if (timestamp >= bucket.resetAt) attemptBuckets.delete(key);
    }
  }
  const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${req.path.toLowerCase().replace(/\/$/, '')}`;
  const timestamp = Date.now();
  const bucket = attemptBuckets.get(key);
  if (!bucket || timestamp >= bucket.resetAt) {
    if (!bucket && attemptBuckets.size >= 10_000) {
      res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      return;
    }
    attemptBuckets.set(key, { count: 1, resetAt: timestamp + WINDOW_MS });
    next();
    return;
  }
  if (bucket.count >= ATTEMPT_LIMIT) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - timestamp) / 1000)));
    res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    return;
  }
  bucket.count += 1;
  next();
}

router.post('/register', limitAuthAttempts, boundPasswordWork(register));
router.post('/login', limitAuthAttempts, boundPasswordWork(login));
router.post('/logout', logout);
router.get('/session', currentSession);

export default router;
