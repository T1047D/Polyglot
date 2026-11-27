import express from 'express';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { generateContentBatch } from './server/batchGenerator.ts';
import type { DifficultyLevel, LearningItem, SectionId } from './src/types/polyglot.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const VALID_SECTIONS: SectionId[] = ['vocabulary', 'phrases', 'patterns', 'questions'];

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Automated Batch Generation Route (chunks >50 requests cleanly on server)
  app.post('/api/generate-batch', async (req, res) => {
    try {
      const {
        languageId,
        languageName,
        nativeName,
        levelSystem,
        levels,
        section,
        count,
        difficulty,
        focusCategory,
        existingTerms,
      } = req.body || {};

      if (!languageId || !languageName || !VALID_SECTIONS.includes(section)) {
        res.status(400).json({ error: 'Invalid languageId, languageName, or section.' });
        return;
      }

      const targetCount = Math.min(Math.max(1, Number(count) || 25), 200);
      const validDifficulty: DifficultyLevel | 'Mixed' =
        difficulty === 'Beginner' ||
        difficulty === 'Intermediate' ||
        difficulty === 'Advanced' ||
        difficulty === 'Mixed'
          ? difficulty
          : 'Mixed';

      const collected: LearningItem[] = [];
      const seenTerms = new Set<string>(
        Array.isArray(existingTerms)
          ? existingTerms.map((t: unknown) => String(t).trim().toLowerCase())
          : []
      );

      // Process in chunks of up to 50 items per Gemini call for reliability
      let remaining = targetCount;
      while (remaining > 0) {
        const chunkSize = Math.min(remaining, 50);
        const batch = await generateContentBatch({
          languageId: String(languageId),
          languageName: String(languageName),
          nativeName: String(nativeName || languageName),
          levelSystem: String(levelSystem || 'CEFR'),
          levels: Array.isArray(levels) && levels.length > 0 ? levels.map(String) : ['Beginner', 'Intermediate', 'Advanced'],
          section,
          count: chunkSize,
          difficulty: validDifficulty,
          focusCategory: focusCategory ? String(focusCategory).trim() : undefined,
          existingTerms: Array.from(seenTerms),
        });

        for (const item of batch) {
          seenTerms.add(item.term.toLowerCase());
          collected.push(item);
        }

        remaining -= chunkSize;
        if (batch.length === 0) break;
      }

      res.json({ items: collected, generatedCount: collected.length });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Batch generation failed.';
      const status =
        message.includes('API_KEY') || message.includes('403') || message.includes('400')
          ? 400
          : 500;
      res.status(status).json({ error: message });
    }
  });

  // Save section JSON directly to public/data/{lang}/{section}.json during local development
  app.post('/api/save-section', (req, res) => {
    try {
      const { languageId, section, items } = req.body || {};
      const safeLangId = String(languageId || '').replace(/[^a-z0-9-]/gi, '');
      if (!safeLangId || !VALID_SECTIONS.includes(section) || !Array.isArray(items)) {
        res.status(400).json({ error: 'Invalid languageId, section, or items array.' });
        return;
      }

      const dirPath = path.resolve(ROOT_DIR, 'public', 'data', safeLangId);
      fs.mkdirSync(dirPath, { recursive: true });
      const filePath = path.join(dirPath, `${section}.json`);
      const payload = {
        languageId: safeLangId,
        section,
        updatedAt: new Date().toISOString().slice(0, 10),
        items,
      };
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');

      res.json({
        saved: true,
        path: `public/data/${safeLangId}/${section}.json`,
        count: items.length,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to write section JSON file.';
      res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Polyglot server listening on http://localhost:${PORT}`);
  });
}

startServer();
