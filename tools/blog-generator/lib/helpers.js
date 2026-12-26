import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { GoogleGenerativeAI } from '@google/generative-ai';

export const TEXT_MODEL_CHAIN = [
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash-lite',
];

export const IMAGE_MODEL_CHAIN = [
  'gemini-3.1-flash-image',
  'gemini-3-pro-image',
  'gemini-2.5-flash-image',
];

const RATE_LIMIT_PATTERNS = [
  'resource_exhausted',
  'resource has been exhausted',
  'too many requests',
  ' 429 ',
  ': 429',
];

const FALLBACK_STOCK_URL =
  'https://loremflickr.com/1024/576/technology,coding,hardware,minimalist';

export function extractErrorStatus(error) {
  return error?.status ?? error?.statusCode ?? error?.cause?.status;
}

export function isRateLimitError(error) {
  if (extractErrorStatus(error) === 429) return true;
  const message = (error?.message || String(error)).toLowerCase();
  return RATE_LIMIT_PATTERNS.some((pattern) => message.includes(pattern));
}

function shouldFallbackModel(error, index, chainLength) {
  return isRateLimitError(error) && index < chainLength - 1;
}

export function slugifyTitle(title) {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function cleanJsonFence(text) {
  return text.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
}

export function cleanMarkdownFence(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('```markdown')) {
    return trimmed.replace(/^```markdown\s*/i, '').replace(/```\s*$/, '').trim();
  }
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```\s*/, '').replace(/```\s*$/, '').trim();
  }
  return trimmed;
}

function requireGeminiApiKey(apiKey) {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not set in environment variables.');
  }
}

async function runModelFallbackChain(chain, invoke) {
  let lastError;
  for (let i = 0; i < chain.length; i++) {
    const modelName = chain[i];
    try {
      return await invoke(modelName);
    } catch (error) {
      lastError = error;
      if (shouldFallbackModel(error, i, chain.length)) {
        console.warn(`Rate limit hit on ${modelName}, stepping down to ${chain[i + 1]}...`);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function requestGeminiText({ genAI, modelName, generationConfig, prompt }) {
  const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
  const result = await model.generateContent(prompt);
  console.log(`Text generated successfully using model: ${modelName}`);
  return result;
}

export async function generateGeminiTextWithFallback({ apiKey, prompt, isJson = false }) {
  requireGeminiApiKey(apiKey);
  const genAI = new GoogleGenerativeAI(apiKey);
  const generationConfig = isJson ? { responseMimeType: 'application/json' } : {};
  return runModelFallbackChain(TEXT_MODEL_CHAIN, (modelName) =>
    requestGeminiText({ genAI, modelName, generationConfig, prompt })
  );
}

function extractInlineImageBuffer(data, modelName) {
  const parts = data.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part) => part.inlineData?.data);
  if (!imagePart) {
    throw new Error(`No image data in response from ${modelName}`);
  }
  return Buffer.from(imagePart.inlineData.data, 'base64');
}

async function requestGeminiImage({ apiKey, modelName, promptText }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '16:9' },
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    const error = new Error(
      `Gemini Image API error (${modelName}): ${response.status} ${response.statusText} - ${errorText}`
    );
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  return extractInlineImageBuffer(data, modelName);
}

export async function generateAIImageBufferWithFallback({ apiKey, promptText }) {
  requireGeminiApiKey(apiKey);
  return runModelFallbackChain(IMAGE_MODEL_CHAIN, async (modelName) => {
    const buffer = await requestGeminiImage({ apiKey, modelName, promptText });
    console.log(`Image generated successfully using model: ${modelName}`);
    return { buffer, modelName };
  });
}

export async function fetchFallbackStockImageBuffer() {
  const response = await fetch(FALLBACK_STOCK_URL);
  if (!response.ok) {
    throw new Error(`LoremFlickr API failed: ${response.status} ${response.statusText}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export async function saveWebpBuffer(buffer, outputPath) {
  await sharp(buffer).webp({ quality: 85 }).toFile(outputPath);
}

export async function retryCall(fn, retries = 10, delayMs = 60000) {
  try {
    return await fn();
  } catch (error) {
    if (retries <= 0) {
      throw error;
    }
    console.warn(
      `API call failed (503/429/FetchError). Retrying in ${delayMs}ms... (Remaining retries: ${retries}). Error: ${error.message}`
    );
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return retryCall(fn, retries - 1, delayMs * 2);
  }
}

function parseTagList(rawValue) {
  const tagMatch = rawValue.match(/\[(.*)\]/);
  if (!tagMatch) return [];
  return tagMatch[1].split(',').map((t) => t.trim().replace(/['"]/g, ''));
}

export function parseFrontmatterContent(content) {
  const match = content.match(/^---\r?\n([\s\S]+?)\r?\n---/);
  if (!match) return {};
  const result = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    result[key] = key === 'tags' ? parseTagList(val) : val;
  }
  return result;
}

function extractPostSummary(filepath, fallbackTitle) {
  const content = fs.readFileSync(filepath, 'utf-8');
  if (!/^---\r?\n([\s\S]+?)\r?\n---/.test(content)) return null;
  const fm = parseFrontmatterContent(content);
  return {
    title: fm.title || fallbackTitle,
    description: fm.description || '',
    tags: Array.isArray(fm.tags) ? fm.tags : [],
  };
}

export function getExistingPostsContext(blogContentPath, limit = 10) {
  try {
    if (!fs.existsSync(blogContentPath)) return [];
    const files = fs
      .readdirSync(blogContentPath)
      .filter((f) => f.endsWith('.md') || f.endsWith('.mdx'));

    const posts = [];
    for (const file of files) {
      const summary = extractPostSummary(path.join(blogContentPath, file), file);
      if (summary) posts.push(summary);
    }
    return posts.slice(0, limit);
  } catch (error) {
    console.error('Error reading existing posts:', error);
    return [];
  }
}

export function appendIdeasToFile(dataDir, rawIdeas, maxEntries = 50) {
  const ideasWithIds = rawIdeas.map((idea, index) => ({
    id: `idea_${Date.now()}_${index}`,
    ...idea,
    generatedAt: new Date().toISOString(),
  }));

  const filepath = path.join(dataDir, 'ideas.json');
  let existingIdeas = [];
  if (fs.existsSync(filepath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
      existingIdeas = Array.isArray(parsed) ? parsed : [];
    } catch {
      existingIdeas = [];
    }
  }

  const limitedIdeas = [...ideasWithIds, ...existingIdeas].slice(0, maxEntries);
  fs.writeFileSync(filepath, JSON.stringify(limitedIdeas, null, 2));
  return ideasWithIds;
}

export function buildIdeasPrompt({ existingPosts, keywords = '', authorProfile }) {
  const contextText =
    existingPosts.length > 0
      ? `Here are some of the existing blog posts on the site for reference:\n${existingPosts
          .map(
            (p) =>
              `- Title: "${p.title}"\n  Description: "${p.description}"\n  Tags: ${JSON.stringify(p.tags)}`
          )
          .join('\n')}`
      : 'The blog is new and does not have any posts yet.';

  const keywordInstruction =
    keywords && keywords.trim()
      ? `\nCRITICAL: You MUST brainstorm and generate ideas specifically based on or closely related to these custom keywords/themes: "${keywords.trim()}". Align these ideas with Chris's writing style and context.`
      : '';

  return `You are a blog post idea generator for Chris Tran's personal website and blog (christran.io). 
  ${authorProfile}
  
  ${contextText}
  ${keywordInstruction}
  
  Generate exactly 3 fresh, interesting, and highly engaging blog post ideas that fit his style. For each idea, provide:
  - A short, catchy title
  - A description/hook (1-2 sentences summarizing the angle of the post)
  - A brief outline (3 bullet points showing the logical flow)
  - Suggested tags (3-5 tags)
  
  Return the output as a valid JSON object matching this structure:
  {
    "ideas": [
      {
        "title": "Title of the post",
        "description": "Short description of the blog post.",
        "outline": [
          "Point 1 to cover",
          "Point 2 to cover",
          "Point 3 to cover"
        ],
        "tags": ["Tag1", "Tag2", "Tag3"]
      }
    ]
  }
  Do not return any other text, markdown formatting, or HTML wrap outside the JSON object itself. Make sure the JSON is perfectly valid.`;
}

export function buildIdeasEmailHtml({ ideas, dashboardUrl }) {
  const ideasHtml = ideas
    .map(
      (idea, idx) => `
    <div style="margin-bottom: 24px; padding: 16px; border: 1px solid #e2e8f0; border-radius: 8px; background-color: #f8fafc;">
      <h3 style="margin-top: 0; color: #1e293b; font-size: 18px;">${idx + 1}. ${idea.title}</h3>
      <p style="color: #475569; font-style: italic; margin-bottom: 12px;">"${idea.description}"</p>
      <strong style="color: #64748b; font-size: 14px; display: block; margin-bottom: 4px;">Proposed Outline:</strong>
      <ul style="margin-top: 0; padding-left: 20px; color: #334155;">
        ${idea.outline.map((pt) => `<li>${pt}</li>`).join('')}
      </ul>
      <div style="margin-top: 12px;">
        ${idea.tags
          .map(
            (tag) =>
              `<span style="display: inline-block; background-color: #e2e8f0; color: #475569; padding: 2px 8px; border-radius: 4px; font-size: 12px; margin-right: 6px;">#${tag}</span>`
          )
          .join('')}
      </div>
    </div>
  `
    )
    .join('');

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #334155;">
      <h2 style="color: #6366f1; border-bottom: 2px solid #e2e8f0; padding-bottom: 10px; margin-bottom: 20px;">💡 Daily Blog Post Ideas</h2>
      <p style="font-size: 16px; line-height: 1.5;">Hi Chris, here are your blog ideas generated for today, <strong>${new Date().toLocaleDateString()}</strong>:</p>
      
      ${ideasHtml}
      
      <div style="margin-top: 30px; text-align: center;">
        <a href="${dashboardUrl}" style="background-color: #6366f1; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">Open Dashboard to Write & Publish</a>
      </div>
      <p style="font-size: 12px; color: #94a3b8; text-align: center; margin-top: 40px; border-top: 1px solid #e2e8f0; padding-top: 20px;">
        Sent automatically by Christran.io Blog Post Generator Tool.
      </p>
    </div>
  `;
}
