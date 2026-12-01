import { browserManager } from '../engine/browserManager.js';
import { testMatrixGenerator } from '../engine/testMatrixGenerator.js';
import { reportManager } from '../engine/reportManager.js';
import { handleNavigate } from './navigate.js';
import { knowledgeRetriever } from '../knowledge/index.js';

export async function handlePlanTestMatrix(args: { url?: string }) {
  let page = browserManager.getPage();

  if (args.url) {
    await handleNavigate({ url: args.url });
    page = browserManager.getPage();
  }

  if (!page) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Vui lòng cung cấp URL hoặc khởi động trình duyệt trước khi lập ma trận kiểm thử.'
        }
      ]
    };
  }

  const result = await testMatrixGenerator.generateMatrix(page);

  let knowledgeSection = '';
  try {
    const session = reportManager.getCurrentSession();
    const recall = knowledgeRetriever.query({
      url: page.url(),
      environment: session?.environment.name,
      limit: 5,
    });
    if (recall.hits.length > 0) {
      knowledgeSection = `\n\n---\n### Adaptive Knowledge Graph Context (${recall.hits.length} mục đã học cho ứng dụng này)\n${recall.summaryText}`;
    }
  } catch {
    // Non-fatal
  }

  return {
    content: [
      {
        type: 'text',
        text: `${result.markdown}${knowledgeSection}`
      }
    ]
  };
}

