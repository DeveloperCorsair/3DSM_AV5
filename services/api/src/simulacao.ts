import { Express } from 'express';
import { z } from 'zod';
import { parseOrThrow } from './lib/contracts';
import { asyncHandler } from './lib/http';
import { RecomendacaoService } from './recomendacao-service';

/** Só para demonstração (SIMULACAO_HABILITADA=true): injeta atraso na estratégia principal. */
export function registrarSimulacao(app: Express, servico: RecomendacaoService): void {
  const corpo = z.object({ atrasoMs: z.number().int().min(0).max(6000) });
  app.post(
    '/simulacao/latencia',
    asyncHandler(async (req, res) => {
      servico.atrasoSimuladoMs = parseOrThrow(corpo, req.body).atrasoMs;
      res.json({ atrasoMs: servico.atrasoSimuladoMs });
    }),
  );
}
