import { Router } from 'express';
import { z } from 'zod';

import { runSort } from '../ai/sort.ts';
import * as store from '../store.ts';

export const sortRouter = Router();

/**
 * "Sort your pocket", streamed. Server-sent events rather than one JSON
 * response: the agent can spend several tool calls finding things, and
 * watching it search is most of what makes this feel like asking a person
 * rather than filling out a form.
 */
sortRouter.post('/', async (req, res) => {
  const parsed = z.object({
    prompt: z.string().min(1).max(2000),
    pocketId: z.string().nullable().optional(),
    allowApiFallback: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Describe how you want your pocket sorted.' }); return; }

  if (parsed.data.pocketId && !store.getPocket(parsed.data.pocketId)) {
    res.status(404).json({ error: 'Pocket not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  try {
    for await (const event of runSort({
      prompt: parsed.data.prompt,
      pocketId: parsed.data.pocketId ?? null,
      allowApiFallback: parsed.data.allowApiFallback ?? false,
    })) {
      send(event);
    }
  } catch (error) {
    send({ type: 'error', error: (error as Error).message });
  } finally {
    res.end();
  }
});
