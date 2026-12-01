import { midsceneBridge } from '../engine/midsceneBridge.js';
import { browserManager } from '../engine/browserManager.js';
import { reportManager } from '../engine/reportManager.js';
import { knowledgeFeedbackLoop } from '../knowledge/index.js';

export async function handleInspect() {
  const result = await midsceneBridge.inspect();

  let hintsSection = '';
  try {
    const page = browserManager.getPage();
    const session = reportManager.getCurrentSession();
    if (page && result.summary) {
      const recall = knowledgeFeedbackLoop.onInspect({
        url: page.url(),
        summary: result.summary,
        activeEnv: session?.environment.name,
      });
      if (recall.hits.length > 0) {
        hintsSection = `\n\n[Knowledge Graph Hints (${recall.hits.length})]:\n${recall.summaryText}`;
      }
    }
  } catch {
    // Non-fatal knowledge hook
  }

  return {
    content: [
      {
        type: 'text',
        text: `${result.summary}${hintsSection}`
      }
    ]
  };
}

