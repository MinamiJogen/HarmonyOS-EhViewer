import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';
import { fineDecode } from '../../../main/ets/reader/translation/FineApi';
import { fineImageGroups } from '../../../main/ets/reader/translation/FineFiles';
import { FineJob, fineNext, finePlan, fineReceive } from '../../../main/ets/reader/translation/FinePlan';
import { loadFineReply, removeFineReplies, storeFineReply } from '../../../main/ets/reader/translation/FineReplies';
import { mangaLabels } from '../../../main/ets/reader/translation/MangaTypeset';

// Isolated from the production queue. Never read a key, open a gallery or make a network request.
function sample(pages: number): FineJob {
  const job: FineJob = {
    id: util.generateRandomUUID(), fingerprint: '', created: Date.now(), provider: 'grok-batch', model: 'grok-4.7',
    record: { gid: 1, token: 'unit', title: '纸船', titleJpn: '', cover: '', detailUrl: '', site: 'test',
      uploader: '', categoryLabel: '', posted: '', pages, language: 'Japanese', rating: 0 },
    state: 'active', phase: '', percent: 100, error: '', background: '', base: '', origin: 1, enabled: true,
    sheets: [], pending: [], tokens: 0, usd: -1, missingCost: false, reused: 0, completed: 0, submitted: pages
  };
  const ids: string[] = [];
  for (let i = 0; i < pages; i++) ids.push('page-' + i);
  finePlan(job, ids);
  job.pending.push({ indices: fineNext(job), session: 'test', requestId: util.generateRandomUUID() });
  return job;
}

function answer(pages: number, missing: number = -1): string {
  const rows: string[] = [];
  for (let i = pages - 1; i >= 0; i--) {
    const text = '纸船飘到河对岸了。第' + (i + 1) + '页';
    const regions = i === 0 ? '[]' :
      '[{"left":650,"right":900,"top":50,"bottom":400,"text":' + JSON.stringify(text) + '}]';
    rows.push('{"index":' + i + ',"complete":' + (i !== missing) + ',"regions":' + regions + '}');
  }
  return '{"status":"inline","reason":"none","pages":[' + rows.join(',') + ']}';
}

export default function fineTranslationTest() {
  describe('FineTranslationOnDevice', () => {
    it('singleBookAndContextSplit', 0, () => {
      const indices: number[] = [];
      const paths: string[] = [];
      const sizes: number[] = [];
      const weights: number[] = [];
      for (let i = 0; i < 100; i++) {
        indices.push(i);
        paths.push('sample-' + i + '.jpg');
        sizes.push(i === 0 ? 176135 : 176123);
        weights.push(i < 60 ? 3174 : 3175);
      }
      const single = fineImageGroups(indices, paths, sizes, weights);
      expect(single.length).assertEqual(1);
      expect(single[0].length).assertEqual(100);
      const full = fineImageGroups(indices, paths, sizes.map((n: number) => n + 110000), weights);
      expect(full.length).assertEqual(1);
      expect(full[0].length).assertEqual(100);
      expect(full[0].join(',')).assertEqual(indices.join(','));
      const dense = fineImageGroups(indices, paths, sizes, weights.map((n: number) => n + 3500));
      expect(dense.length).assertEqual(2);
      expect(dense[0].length).assertEqual(59);
      expect(dense[0].concat(dense[1]).join(',')).assertEqual(indices.join(','));
    });

    it('roundTripHundredPages', 0, async () => {
      const job = sample(100);
      const group = job.pending[0];
      const root = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir + '/fine-test-' + job.id;
      fileIo.mkdirSync(root);
      try {
        const text = answer(100);
        const result = await fineDecode({ text, tokens: 400, usd: 0.01, requestId: group.requestId, refusal: false,
          error: '' }, 'test-credential', (kind: string, raw: string) =>
            storeFineReply(root, job, group.requestId, kind, raw, () => true));
        expect(fineReceive(job, group, result)).assertEqual('');
        const restored = JSON.parse(JSON.stringify(job)) as FineJob;
        expect(restored.completed).assertEqual(100);
        expect(restored.pending.length).assertEqual(0);
        expect(restored.tokens).assertEqual(400);
        expect(restored.usd).assertEqual(0.01);
        expect(restored.sheets[0].regions.length).assertEqual(0);
        expect(restored.replies?.length).assertEqual(1);
        const replies = restored.replies ?? [];
        expect(await loadFineReply(root, restored.id, replies[0])).assertEqual(text);
        for (let i = 1; i < 100; i++) {
          const labels = mangaLabels(restored.sheets[i].regions, 0.75, 360, 640);
          expect(labels.length).assertEqual(1);
          expect(labels[0].mask.text).assertEqual('纸船飘到河对岸了。第' + (i + 1) + '页');
          expect(labels[0].mask.x).assertEqual(234);
          expect(labels[0].mask.y).assertEqual(104);
          expect(labels[0].size > 0 && labels[0].runs.length > 0).assertTrue();
        }
      } finally {
        removeFineReplies(root, job.id);
        fileIo.rmdirSync(root);
      }
    });

    it('preserveCompletedPages', 0, async () => {
      const job = sample(100);
      const group = job.pending[0];
      const result = await fineDecode({ text: answer(100, 48), tokens: 10, usd: 0.01, requestId: group.requestId,
        refusal: false, error: '' }, 'test-credential', async () => {});
      expect(fineReceive(job, group, result)).assertContain('1 页未完成');
      expect(job.completed).assertEqual(99);
      expect(fineNext(job).join(',')).assertEqual('48');
    });

    it('malformedReplyDoesNotOverwriteReader', 0, async () => {
      const job = sample(100);
      const group = job.pending[0];
      let saved = '';
      const invalid = answer(100).slice(0, -22);
      const result = await fineDecode({ text: invalid, tokens: 10, usd: 0.01, requestId: group.requestId,
        refusal: false, error: '' }, 'test-credential', async (kind: string, raw: string) => {
        saved = raw;
      });
      expect(result.state).assertEqual('failed');
      expect(result.reread).assertTrue();
      expect(saved).assertEqual(invalid);
      expect(job.completed).assertEqual(0);
      expect(job.pending.length).assertEqual(1);
    });
  });
}
