import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Resend } from 'resend';
import cron from 'node-cron';
import { exec } from 'child_process';
import { promisify } from 'util';
import {
  appendIdeasToFile,
  buildIdeasEmailHtml,
  buildIdeasPrompt,
  cleanJsonFence,
  cleanMarkdownFence,
  fetchFallbackStockImageBuffer,
  generateAIImageBufferWithFallback,
  generateGeminiTextWithFallback,
  getExistingPostsContext as readExistingPostsContext,
  parseFrontmatterContent,
  retryCall,
  saveWebpBuffer,
  slugifyTitle,
} from './lib/helpers.js';

const execPromise = promisify(exec);

// Load environment variables
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Serve static dashboard files
app.use(express.static(path.join(__dirname, 'public')));

// Configuration
const PORT = process.env.PORT || 5000;
const BLOG_CONTENT_PATH = path.resolve(__dirname, process.env.BLOG_CONTENT_PATH || '../../src/content/blog');
const ASSETS_IMG_PATH = path.resolve(__dirname, process.env.ASSETS_IMG_PATH || '../../src/assets/img/blog');
const DATA_DIR = path.join(__dirname, 'data');

const REPO_ROOT = path.resolve(__dirname, '../..');


// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(ASSETS_IMG_PATH)) {
  fs.mkdirSync(ASSETS_IMG_PATH, { recursive: true });
}

// Serve temporary generated images
app.use('/api/temp-images', express.static(DATA_DIR));



// Initial API checks
const hasGeminiKey = !!process.env.GEMINI_API_KEY;
const hasResendKey = !!process.env.RESEND_API_KEY;
const userEmail = process.env.USER_EMAIL || '';
const senderEmail = process.env.SENDER_EMAIL || 'onboarding@resend.dev';

console.log('Blog Generator Server Initializing...');
console.log(`- Content Path: ${BLOG_CONTENT_PATH}`);
console.log(`- Gemini API Key: ${hasGeminiKey ? 'Present' : 'MISSING'}`);
console.log(`- Resend API Key: ${hasResendKey ? 'Present' : 'MISSING'}`);
console.log(`- User Email: ${userEmail || 'MISSING'}`);
console.log(`- Sender Email: ${senderEmail}`);

const AUTHOR_PROFILE_SERVER =
  'Chris is a tech enthusiast, software engineer, and system builder who writes about technical topics, hardware, automation, software engineering, and clean code.';

function buildHeroImagePrompt(title, description = '') {
  return `A professional, high-quality modern blog header illustration. Title: "${title}". Description: "${description}". Sleek vector graphic, minimalist digital art style, dark background with vibrant glowing accents of neon purple and deep cyan. No text, no words, no letters, no typography, no logos.`;
}

function generateGeminiText(prompt, isJson = false) {
  return generateGeminiTextWithFallback({
    apiKey: process.env.GEMINI_API_KEY,
    prompt,
    isJson,
  });
}

async function generateAIImageBuffer(promptText) {
  const { buffer } = await generateAIImageBufferWithFallback({
    apiKey: process.env.GEMINI_API_KEY,
    promptText,
  });
  return buffer;
}

// Helper to get Gemini Client (wrapper with rate-limit fallback)
function getGeminiModel() {
  return {
    generateContent: (prompt) => generateGeminiText(prompt, true),
  };
}

function getGeminiTextModel() {
  return {
    generateContent: (prompt) => generateGeminiText(prompt, false),
  };
}

// Helper to get Resend Client
function getResend() {
  if (!process.env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is not set in environment variables.');
  }
  return new Resend(process.env.RESEND_API_KEY);
}

// Read existing blog posts metadata for context
async function getExistingPostsContext() {
  return readExistingPostsContext(BLOG_CONTENT_PATH, 10);
}

// Generate blog ideas logic
async function generateBlogIdeas(keywords = '') {
  const existingPosts = await getExistingPostsContext();
  const model = getGeminiModel();
  const prompt = buildIdeasPrompt({
    existingPosts,
    keywords,
    authorProfile: AUTHOR_PROFILE_SERVER,
  });

  const result = await retryCall(() => model.generateContent(prompt));
  const parsedData = JSON.parse(cleanJsonFence(result.response.text()));
  return appendIdeasToFile(DATA_DIR, parsedData.ideas, 50);
}

// Send ideas via email
async function sendIdeasEmail(ideas) {
  if (!userEmail) {
    throw new Error('USER_EMAIL environment variable is not configured.');
  }
  const resend = getResend();
  const dashboardUrl = process.env.DASHBOARD_URL || 'http://localhost:5000';
  const htmlContent = buildIdeasEmailHtml({ ideas, dashboardUrl });

  await resend.emails.send({
    from: senderEmail,
    to: userEmail,
    subject: `💡 Blog Post Ideas for ${new Date().toLocaleDateString()}`,
    html: htmlContent,
  });
}

// Generate a WebP hero image using Gemini image models with fallback chain
async function generateImagenHeroImage(title, description, slug) {
  if (!process.env.GEMINI_API_KEY) {
    console.warn('Skipping image generation: GEMINI_API_KEY missing.');
    return '/img/google-antigravity.png';
  }

  const promptText = buildHeroImagePrompt(title, description);
  const filename = `${slug}.webp`;
  const outputPath = path.join(ASSETS_IMG_PATH, filename);

  console.log(`Generating AI Hero Image for slug: ${slug}...`);
  try {
    const buffer = await retryCall(() => generateAIImageBuffer(promptText));
    console.log(`Converting generated image to optimized WebP at: ${outputPath}`);
    await saveWebpBuffer(buffer, outputPath);
    console.log(`✅ AI Hero Image successfully generated and saved: /img/${filename}`);
    return `/img/${filename}`;
  } catch (error) {
    console.error('❌ Gemini image generation failed:', error.message);
    console.log('🔄 Falling back to free high-quality stock photo via LoremFlickr...');
    return saveFallbackHeroImage(filename, outputPath);
  }
}

async function saveFallbackHeroImage(filename, outputPath) {
  try {
    const buffer = await fetchFallbackStockImageBuffer();
    console.log(`Converting fetched image to optimized WebP at: ${outputPath}`);
    await saveWebpBuffer(buffer, outputPath);
    console.log(`✅ Fallback Hero Image successfully saved: /img/${filename}`);
    return `/img/${filename}`;
  } catch (fallbackError) {
    console.error('❌ Failed to generate fallback Hero Image:', fallbackError);
    return '/img/google-antigravity.png';
  }
}



// Generate draft logic
async function generateDraft(idea) {
  const model = getGeminiTextModel();

  // Generate default slug for the image filename
  const slug = slugifyTitle(idea.title);

  // Generate the AI hero image first
  const heroImageUrl = await generateImagenHeroImage(idea.title, idea.description, slug);

  const prompt = `You are a professional technical writer and tech blogger. You are drafting a blog post for Chris Tran's personal site (christran.io).
  
  Topic Details:
  - Title: "${idea.title}"
  - Description: "${idea.description}"
  - Outline:
    ${idea.outline.map((pt, idx) => `  ${idx + 1}. ${pt}`).join('\n')}
  - Tags: ${JSON.stringify(idea.tags)}
  
  Write a comprehensive, engaging, and highly informative blog post based on this outline.
  
  Writing Style Guidelines:
  - Tone: Engaging, expert yet accessible, personal (use "I" when sharing perspectives), and authoritative.
  - Structure: Use clear Markdown headings (H2, H3), paragraphs, bullet points, code blocks (if applicable), and bold text for emphasis.
  - Context: It must read like a polished article on a personal engineering/tech website, not an AI summary.
  - Length: Aim for 800 - 1200 words. Include an interesting introduction, body sections corresponding to the outline points, and a solid conclusion.
  
  CRITICAL: You must begin the post with Astro-compatible YAML frontmatter. It should be formatted exactly like this:
  ---
  title: "${idea.title.replace(/"/g, '\\"')}"
  author: "Chris Tran"
  pubDate: "${new Date().toISOString().split('T')[0]}"
  heroImage: "${heroImageUrl}"
  description: "${idea.description.replace(/"/g, '\\"')}"
  tags: ${JSON.stringify(idea.tags)}
  ---
  
  Return only the complete Markdown content, including the YAML frontmatter. Do not wrap the entire output in a markdown block (e.g. do not wrap the frontmatter and content in \`\`\`markdown ... \`\`\`). Just output raw markdown text.`;

  const result = await retryCall(() => model.generateContent(prompt));
  const cleanDraft = cleanMarkdownFence(result.response.text());

  // Save active draft to server
  const activeDraft = {
    idea,
    content: cleanDraft,
    generatedAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(DATA_DIR, 'active-draft.json'), JSON.stringify(activeDraft, null, 2));

  return cleanDraft;
}

// Send draft email
async function sendDraftEmail(title, draftContent) {
  if (!userEmail) return;
  const resend = getResend();
  const dashboardUrl = process.env.DASHBOARD_URL || 'http://localhost:5000';

  // Convert markdown to very basic HTML for preview in email
  const htmlContent = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 700px; margin: 0 auto; padding: 20px; color: #334155;">
      <h2 style="color: #6366f1; border-bottom: 2px solid #e2e8f0; padding-bottom: 10px;">📝 Draft Generated: ${title}</h2>
      <p>Hi Chris, your blog post draft has been generated. You can review the draft below or edit it in your local dashboard.</p>
      
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; font-family: monospace; white-space: pre-wrap; font-size: 14px; color: #334155; line-height: 1.6; margin: 20px 0; max-height: 500px; overflow-y: auto;">
        ${draftContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}
      </div>
      
      <div style="margin-top: 30px; text-align: center;">
        <a href="${dashboardUrl}" style="background-color: #6366f1; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">Open Dashboard to Edit & Commit</a>
      </div>

    </div>
  `;

  await resend.emails.send({
    from: senderEmail,
    to: userEmail,
    subject: `📝 Blog Draft: ${title}`,
    html: htmlContent
  });
}

// Refine draft logic
async function refineDraft(currentDraft, suggestion) {
  const model = getGeminiTextModel();

  const prompt = `You are a professional technical editor. I have a draft of a blog post, and I want you to refine it based on specific suggestions.
  
  Suggestions/Feedback:
  "${suggestion}"
  
  Here is the current draft (including YAML frontmatter):
  ${currentDraft}
  
  Apply the feedback carefully. Maintain the Astro-compatible YAML frontmatter at the beginning of the file, updating it if necessary (e.g. if the title changes). Make sure the content flow is natural, the markdown formatting is clean, and the writing style remains cohesive.
  
  Return only the complete updated Markdown content. Do not wrap the output in a markdown block (e.g. do not wrap the frontmatter and content in \`\`\`markdown ... \`\`\`). Just output raw markdown text.`;

  const result = await retryCall(() => model.generateContent(prompt));
  const cleanRefined = cleanMarkdownFence(result.response.text());

  // Update saved active draft
  let activeDraft = {};
  try {
    activeDraft = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'active-draft.json'), 'utf-8'));
  } catch (e) {
    activeDraft = { generatedAt: new Date().toISOString() };
  }

  activeDraft.content = cleanRefined;
  activeDraft.refinedAt = new Date().toISOString();
  fs.writeFileSync(path.join(DATA_DIR, 'active-draft.json'), JSON.stringify(activeDraft, null, 2));

  return cleanRefined;
}

// --- Helpers for Hero Image Manager ---

function parseMarkdownFile(filepath) {
  const content = fs.readFileSync(filepath, 'utf-8');
  const slug = path.basename(filepath, path.extname(filepath));
  const fm = parseFrontmatterContent(content);
  return {
    slug,
    title: fm.title || slug,
    heroImage: fm.heroImage || '',
    description: fm.description || '',
    tags: fm.tags || [],
    filename: path.basename(filepath),
  };
}

function updateFrontmatterHeroImage(content, heroImagePath) {
  const match = content.match(/^---\r?\n([\s\S]+?)\r?\n---/);
  if (!match) {
    return `---\nheroImage: "${heroImagePath}"\n---\n${content}`;
  }
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const fm = match[1];
  const updatedFm = /heroImage:\s*.+/.test(fm)
    ? fm.replace(/heroImage:\s*.+/, `heroImage: "${heroImagePath}"`)
    : `${fm.trim()}${newline}heroImage: "${heroImagePath}"`;
  return content.replace(/^---\r?\n([\s\S]+?)\r?\n---/, `---${newline}${updatedFm}${newline}---`);
}

function getDraftSlug(draft) {
  return draft?.idea?.title ? slugifyTitle(draft.idea.title) : '';
}

function updateActiveDraftHeroImage(slug, heroImagePath) {
  const draftFile = path.join(DATA_DIR, 'active-draft.json');
  if (!fs.existsSync(draftFile)) return;
  try {
    const draft = JSON.parse(fs.readFileSync(draftFile, 'utf-8'));
    if (getDraftSlug(draft) !== slug && slug !== 'active-draft') return;
    draft.content = updateFrontmatterHeroImage(draft.content, heroImagePath);
    fs.writeFileSync(draftFile, JSON.stringify(draft, null, 2));
    console.log(`Updated heroImage in active-draft.json to ${heroImagePath}`);
  } catch (e) {
    console.error('Error updating active draft image frontmatter:', e);
  }
}

function updateSavedPostHeroImage(slug, heroImagePath) {
  for (const ext of ['.md', '.mdx']) {
    const filename = `${slug}${ext}`;
    const postPath = path.join(BLOG_CONTENT_PATH, filename);
    if (!fs.existsSync(postPath)) continue;
    const updated = updateFrontmatterHeroImage(fs.readFileSync(postPath, 'utf-8'), heroImagePath);
    fs.writeFileSync(postPath, updated, 'utf-8');
    console.log(`Updated heroImage in ${filename} to ${heroImagePath}`);
    return;
  }
}

function updatePostHeroImage(slug, heroImagePath) {
  updateActiveDraftHeroImage(slug, heroImagePath);
  updateSavedPostHeroImage(slug, heroImagePath);
}

function buildActiveDraftInfo(draft) {
  const fm = parseFrontmatterContent(draft.content);
  const idea = draft.idea || {};
  return {
    title: fm.title || idea.title || 'Active Draft',
    slug: getDraftSlug(draft) || 'active-draft',
    heroImage: fm.heroImage || '',
    tags: fm.tags || idea.tags || [],
    isDraft: true,
  };
}

function readActiveDraftInfo() {
  const draftFile = path.join(DATA_DIR, 'active-draft.json');
  if (!fs.existsSync(draftFile)) return null;
  try {
    const draft = JSON.parse(fs.readFileSync(draftFile, 'utf-8'));
    if (!draft?.content) return null;
    return buildActiveDraftInfo(draft);
  } catch (e) {
    console.error('Error reading active draft:', e);
    return null;
  }
}

function readSavedPostsList() {
  if (!fs.existsSync(BLOG_CONTENT_PATH)) return [];
  const files = fs
    .readdirSync(BLOG_CONTENT_PATH)
    .filter((f) => f.endsWith('.md') || f.endsWith('.mdx'));
  return files.map((file) => ({
    ...parseMarkdownFile(path.join(BLOG_CONTENT_PATH, file)),
    isDraft: false,
  }));
}

// --- Endpoints ---

// Get active draft and all saved blog posts
app.get('/api/posts', (req, res) => {
  try {
    res.json({
      activeDraft: readActiveDraftInfo(),
      posts: readSavedPostsList(),
    });
  } catch (error) {
    console.error('Error fetching posts list:', error);
    res.status(500).json({ error: error.message });
  }
});

// Fetch stock image suggestions and resolve redirects
app.get('/api/images/suggest', async (req, res) => {
  try {
    const { title, keywords, slug } = req.query;
    const searchTerms = keywords || title || 'technology';

    console.log(`Fetching suggestions for keywords: "${searchTerms}", slug: "${slug}"`);

    // Picsum Suggestions (random list page to keep it fresh)
    async function fetchPicsumSuggestions() {
      try {
        const page = Math.floor(Math.random() * 15) + 1;
        const response = await fetch(`https://picsum.photos/v2/list?page=${page}&limit=6`);
        if (!response.ok) throw new Error(`Picsum list failed: ${response.status}`);
        const data = await response.json();
        return data.map(item => ({
          id: 'picsum_' + item.id,
          source: 'Picsum.photos',
          url: `https://picsum.photos/id/${item.id}/1024/576`,
          photographer: item.author
        }));
      } catch (e) {
        console.warn('Picsum API request failed, using fallback random URLs:', e.message);
        return Array.from({ length: 6 }).map((_, i) => ({
          id: `picsum_fallback_${i}`,
          source: 'Picsum.photos',
          url: `https://picsum.photos/1024/576?random=${i + 1}`,
          photographer: 'Random Photographer'
        }));
      }
    }

    // LoremFlickr Suggestions - follow redirect on backend to lock down the exact image
    async function resolveLoremFlickr(terms) {
      try {
        const firstTerm = terms.split(',')[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
        const url = `https://loremflickr.com/1024/576/${encodeURIComponent(firstTerm || 'coding')}`;
        const response = await fetch(url, { redirect: 'follow' });
        if (!response.ok) throw new Error(`LoremFlickr failed: ${response.status}`);
        return [{
          id: 'loremflickr_resolved',
          source: 'LoremFlickr',
          url: response.url,
          photographer: 'LoremFlickr Contributor'
        }];
      } catch (e) {
        console.warn('LoremFlickr resolution failed:', e.message);
        return [{
          id: 'loremflickr_fallback',
          source: 'LoremFlickr',
          url: `https://loremflickr.com/1024/576/${terms.split(',')[0] || 'coding'}`,
          photographer: 'LoremFlickr Contributor'
        }];
      }
    }

    // Placehold.co Text Banner Suggestion
    function getPlaceholderSuggestion(postTitle) {
      const cleanTitle = postTitle || 'Blog Post';
      const encoded = encodeURIComponent(cleanTitle.length > 35 ? cleanTitle.substring(0, 35) + '...' : cleanTitle);
      return [{
        id: 'placehold_co',
        source: 'Placehold.co',
        url: `https://placehold.co/1024x576/0f172a/f8fafc/webp?text=${encoded}`,
        photographer: 'Placehold.co Generator'
      }];
    }

    // Pexels Search
    async function searchPexels(terms) {
      const apiKey = process.env.PEXELS_API_KEY;
      if (!apiKey) return [];
      try {
        const query = terms.split(',')[0].trim();
        const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=6&orientation=landscape`;
        const response = await fetch(url, {
          headers: { Authorization: apiKey }
        });
        if (!response.ok) throw new Error(`Pexels API error: ${response.status}`);
        const data = await response.json();
        return (data.photos || []).map(p => ({
          id: 'pexels_' + p.id,
          source: 'Pexels',
          url: p.src.large2x || p.src.large,
          photographer: p.photographer
        }));
      } catch (e) {
        console.error('Pexels API query failed:', e.message);
        return [];
      }
    }

    // Unsplash Search
    async function searchUnsplash(terms) {
      const accessKey = process.env.UNSPLASH_ACCESS_KEY;
      if (!accessKey) return [];
      try {
        const query = terms.split(',')[0].trim();
        const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=6&orientation=landscape`;
        const response = await fetch(url, {
          headers: { Authorization: `Client-ID ${accessKey}` }
        });
        if (!response.ok) throw new Error(`Unsplash API error: ${response.status}`);
        const data = await response.json();
        return (data.results || []).map(p => ({
          id: 'unsplash_' + p.id,
          source: 'Unsplash',
          url: p.urls.regular || p.urls.full,
          photographer: p.user.name
        }));
      } catch (e) {
        console.error('Unsplash API query failed:', e.message);
        return [];
      }
    }

    // Run searches in parallel
    const [picsumRes, loremRes, placeholdRes, pexelsRes, unsplashRes] = await Promise.allSettled([
      fetchPicsumSuggestions(),
      resolveLoremFlickr(searchTerms),
      Promise.resolve(getPlaceholderSuggestion(title)),
      searchPexels(searchTerms),
      searchUnsplash(searchTerms)
    ]);

    const suggestions = [];

    if (picsumRes.status === 'fulfilled') suggestions.push(...picsumRes.value);
    if (loremRes.status === 'fulfilled') suggestions.push(...loremRes.value);
    if (placeholdRes.status === 'fulfilled') suggestions.push(...placeholdRes.value);
    if (pexelsRes.status === 'fulfilled') suggestions.push(...pexelsRes.value);
    if (unsplashRes.status === 'fulfilled') suggestions.push(...unsplashRes.value);

    // Include Gemini image generator card
    suggestions.push({
      id: 'imagen_4_option',
      source: 'Gemini Image',
      requires_generation: true,
      url: '/img/google-antigravity.png',
      photographer: 'Google Gemini AI'
    });

    res.json({
      success: true,
      suggestions
    });
  } catch (error) {
    console.error('Error fetching image suggestions:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Explicitly generate a preview image with Gemini image models
app.post('/api/images/generate-imagen', async (req, res) => {
  try {
    const { title, description, slug } = req.body;
    if (!title || !slug) {
      return res.status(400).json({ success: false, error: 'Missing title or slug.' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(400).json({ success: false, error: 'GEMINI_API_KEY is not set in environment variables.' });
    }

    const promptText = buildHeroImagePrompt(title, description);

    console.log(`Generating AI Hero Image for slug: ${slug}...`);
    const buffer = await retryCall(() => generateAIImageBuffer(promptText));

    const tempFilename = `temp-${slug}-${Date.now()}.webp`;
    const tempOutputPath = path.join(DATA_DIR, tempFilename);

    await saveWebpBuffer(buffer, tempOutputPath);

    console.log(`✅ Gemini temporary image saved: ${tempOutputPath}`);

    res.json({
      success: true,
      imageUrl: `/api/temp-images/${tempFilename}`,
      tempPath: tempFilename
    });
  } catch (error) {
    console.error('❌ Gemini image generation failed:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

const AI_IMAGE_SOURCES = new Set(['Imagen 4', 'Gemini Image']);

function copyTempImageToAssets(tempName, finalOutputPath) {
  const fullTempPath = path.join(DATA_DIR, tempName);
  if (!fs.existsSync(fullTempPath)) {
    throw new Error(`Temporary image file not found at: ${fullTempPath}`);
  }
  fs.copyFileSync(fullTempPath, finalOutputPath);
  console.log(`✅ Copied temp image to ${finalOutputPath}`);
}

async function downloadImageToAssets(imageUrl, finalOutputPath) {
  console.log(`Downloading remote image URL: ${imageUrl}`);
  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`Failed to download remote image: ${response.status} ${response.statusText}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  await saveWebpBuffer(buffer, finalOutputPath);
  console.log(`✅ Saved and WebP-optimized remote image to: ${finalOutputPath}`);
}

async function persistSelectedHeroImage({ imageUrl, source, tempPath, finalOutputPath }) {
  if (AI_IMAGE_SOURCES.has(source) && tempPath) {
    copyTempImageToAssets(tempPath, finalOutputPath);
    return;
  }
  if (imageUrl.startsWith('/api/temp-images/')) {
    copyTempImageToAssets(imageUrl.replace('/api/temp-images/', ''), finalOutputPath);
    return;
  }
  await downloadImageToAssets(imageUrl, finalOutputPath);
}

// Save selected image (remote stock URL or local temp file) to the blog assets path
app.post('/api/images/select', async (req, res) => {
  try {
    const { imageUrl, slug, source, tempPath } = req.body;
    if (!imageUrl || !slug) {
      return res.status(400).json({ success: false, error: 'Missing imageUrl or slug.' });
    }

    const filename = `${slug}.webp`;
    const finalOutputPath = path.join(ASSETS_IMG_PATH, filename);
    console.log(`Saving selected hero image from source: "${source}" for slug: "${slug}"`);

    await persistSelectedHeroImage({ imageUrl, source, tempPath, finalOutputPath });

    const heroImageFrontmatterPath = `/img/${filename}`;
    updatePostHeroImage(slug, heroImageFrontmatterPath);

    res.json({ success: true, heroImage: heroImageFrontmatterPath });
  } catch (error) {
    console.error('Error selecting image:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Handle drag-and-drop manual image uploading (Base64)
app.post('/api/images/upload', async (req, res) => {
  try {
    const { imageBase64, slug } = req.body;
    if (!imageBase64 || !slug) {
      return res.status(400).json({ success: false, error: 'Missing imageBase64 or slug.' });
    }

    console.log(`Processing uploaded image for slug: ${slug}...`);
    const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    const filename = `${slug}.webp`;
    const outputPath = path.join(ASSETS_IMG_PATH, filename);

    await saveWebpBuffer(buffer, outputPath);

    console.log(`✅ Successfully saved uploaded WebP image: ${outputPath}`);

    const heroImageFrontmatterPath = `/img/${filename}`;
    updatePostHeroImage(slug, heroImageFrontmatterPath);

    res.json({
      success: true,
      heroImage: heroImageFrontmatterPath
    });
  } catch (error) {
    console.error('Error uploading image:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});


// Get active config status
app.get('/api/config', (req, res) => {
  res.json({
    hasGeminiKey,
    hasResendKey,
    userEmail,
    senderEmail,
    contentPath: BLOG_CONTENT_PATH
  });
});

// Get currently proposed ideas
app.get('/api/ideas', (req, res) => {
  const filepath = path.join(DATA_DIR, 'ideas.json');
  if (fs.existsSync(filepath)) {
    const data = fs.readFileSync(filepath, 'utf-8');
    return res.json(JSON.parse(data));
  }
  res.json([]);
});

// Generate new ideas
app.post('/api/ideas/generate', async (req, res) => {
  try {
    const { keywords } = req.body;
    const ideas = await generateBlogIdeas(keywords);
    res.json({ success: true, ideas });
  } catch (error) {
    console.error('Error generating ideas:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Send ideas email
app.post('/api/ideas/send-email', async (req, res) => {
  try {
    const filepath = path.join(DATA_DIR, 'ideas.json');
    if (!fs.existsSync(filepath)) {
      return res.status(400).json({ success: false, error: 'No ideas generated yet. Generate ideas first.' });
    }
    const ideas = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
    await sendIdeasEmail(ideas);
    res.json({ success: true, message: 'Ideas sent to email.' });
  } catch (error) {
    console.error('Error sending ideas email:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get active draft
app.get('/api/draft', (req, res) => {
  const filepath = path.join(DATA_DIR, 'active-draft.json');
  if (fs.existsSync(filepath)) {
    const data = fs.readFileSync(filepath, 'utf-8');
    return res.json(JSON.parse(data));
  }
  res.json({ content: '' });
});

function removeIdeaFromStore(ideaId) {
  const filepath = path.join(DATA_DIR, 'ideas.json');
  if (!fs.existsSync(filepath)) return;
  try {
    const ideas = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
    if (!Array.isArray(ideas)) return;
    const updatedIdeas = ideas.filter((i) => i.id !== ideaId);
    fs.writeFileSync(filepath, JSON.stringify(updatedIdeas, null, 2));
  } catch (err) {
    console.error('Failed to update ideas list after draft generation:', err);
  }
}

function notifyDraftEmail(title, draft) {
  if (!hasResendKey || !userEmail) return;
  sendDraftEmail(title, draft).catch((err) => console.error('Failed to email draft:', err));
}

// Generate draft from a topic
app.post('/api/draft/generate', async (req, res) => {
  try {
    const { idea } = req.body;
    if (!idea) {
      return res.status(400).json({ success: false, error: 'Missing idea payload.' });
    }

    const draft = await generateDraft(idea);
    removeIdeaFromStore(idea.id);
    notifyDraftEmail(idea.title, draft);

    res.json({ success: true, content: draft });
  } catch (error) {
    console.error('Error generating draft:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Refine draft using AI instructions
app.post('/api/draft/refine', async (req, res) => {
  try {
    const { content, suggestion } = req.body;
    if (!content || !suggestion) {
      return res.status(400).json({ success: false, error: 'Missing content or suggestion.' });
    }
    const refined = await refineDraft(content, suggestion);
    res.json({ success: true, content: refined });
  } catch (error) {
    console.error('Error refining draft:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Save draft as markdown file in the Astro blog content path
app.post('/api/draft/save', (req, res) => {
  try {
    let { content, slug } = req.body;
    if (!content || !slug) {
      return res.status(400).json({ success: false, error: 'Missing content or slug.' });
    }

    // Ensure slug is clean
    const safeSlug = slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    const filename = `${safeSlug}.md`;
    const finalPath = path.join(BLOG_CONTENT_PATH, filename);

    // Check if the content contains a reference to an image file in frontmatter
    // e.g. heroImage: "/img/some-slug.webp"
    const matchImage = content.match(/heroImage:\s*"\/img\/([^"]+)\.webp"/);
    if (matchImage) {
      const oldImageSlug = matchImage[1];
      if (oldImageSlug !== safeSlug) {
        const oldImgPath = path.join(ASSETS_IMG_PATH, `${oldImageSlug}.webp`);
        const newImgPath = path.join(ASSETS_IMG_PATH, `${safeSlug}.webp`);
        if (fs.existsSync(oldImgPath)) {
          fs.renameSync(oldImgPath, newImgPath);
          console.log(`Renamed image from ${oldImgPath} to ${newImgPath}`);
          // Update the frontmatter value inside the content
          content = content.replace(`heroImage: "/img/${oldImageSlug}.webp"`, `heroImage: "/img/${safeSlug}.webp"`);
        }
      }
    }

    fs.writeFileSync(finalPath, content, 'utf-8');

    res.json({ success: true, filePath: finalPath, filename });
  } catch (error) {
    console.error('Error saving blog post file:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Commit blog post using local git workflow
app.post('/api/git/commit', async (req, res) => {
  try {
    const { message, filename } = req.body;
    if (!message || !filename) {
      return res.status(400).json({ success: false, error: 'Missing commit message or filename.' });
    }

    // Run git commands in sequence
    // 1. Resolve relative paths from repo root
    const relativeFilePath = path.join('src', 'content', 'blog', filename);
    const imageFilename = filename.replace(/\.md$/, '.webp');
    const relativeImagePath = path.join('src', 'assets', 'img', 'blog', imageFilename);

    const fullImagePath = path.join(REPO_ROOT, relativeImagePath);

    console.log(`Git workflow starting in ${REPO_ROOT} for file: ${relativeFilePath}`);

    // Check if the image file exists, and stage it if so
    let gitAddCommand = `git add ${relativeFilePath}`;
    if (fs.existsSync(fullImagePath)) {
      console.log(`Staging associated hero image: ${relativeImagePath}`);
      gitAddCommand += ` ${relativeImagePath}`;
    }

    // git add
    const addResult = await execPromise(gitAddCommand, { cwd: REPO_ROOT });
    console.log('Git Add output:', addResult.stdout, addResult.stderr);

    // git commit
    const commitResult = await execPromise(`git commit -m "${message.replace(/"/g, '\\"')}"`, { cwd: REPO_ROOT });
    console.log('Git Commit output:', commitResult.stdout, commitResult.stderr);

    // git push
    const pushResult = await execPromise(`git push`, { cwd: REPO_ROOT });
    console.log('Git Push output:', pushResult.stdout, pushResult.stderr);

    res.json({
      success: true,
      log: `Git Add:\n${addResult.stdout || 'Done.'}\n\nGit Commit:\n${commitResult.stdout}\n\nGit Push:\n${pushResult.stdout || 'Done.'}`
    });
  } catch (error) {
    console.error('Git Command failed:', error);
    res.status(500).json({
      success: false,
      error: error.message,
      stdout: error.stdout,
      stderr: error.stderr
    });
  }
});


function isDailyCronReady() {
  return Boolean(hasGeminiKey && hasResendKey && userEmail);
}

// Daily Cron Job (Runs every day at 8:00 AM)
// Schedule syntax: minute hour day-of-month month day-of-week
cron.schedule('0 8 * * *', async () => {
  console.log('Cron Job Triggered: Generating daily blog ideas...');
  try {
    if (!isDailyCronReady()) {
      console.warn('Cron skipped: Missing API keys or email config.');
      return;
    }
    const ideas = await generateBlogIdeas();
    await sendIdeasEmail(ideas);
    console.log('Cron successfully sent daily blog ideas.');
  } catch (error) {
    console.error('Error in daily ideas cron job:', error);
  }
});

// Start Server
app.listen(PORT, () => {
  console.log(`===================================================`);
  console.log(`🚀 Blog Generator dashboard running at:`);
  console.log(`   👉 http://localhost:${PORT}`);
  console.log(`===================================================`);
});
