import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Resend } from 'resend';
import {
  appendIdeasToFile,
  buildIdeasEmailHtml,
  buildIdeasPrompt,
  cleanJsonFence,
  generateGeminiTextWithFallback,
  getExistingPostsContext,
  retryCall,
} from '../lib/helpers.js';

// Load env
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '../.env') });

const BLOG_CONTENT_PATH = path.resolve(__dirname, process.env.BLOG_CONTENT_PATH || '../../../src/content/blog');
const DATA_DIR = path.join(__dirname, '../data');

// Ensure data dir exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const geminiKey = process.env.GEMINI_API_KEY;
const resendKey = process.env.RESEND_API_KEY;
const userEmail = process.env.USER_EMAIL;
const senderEmail = process.env.SENDER_EMAIL || 'onboarding@resend.dev';

if (!geminiKey || !resendKey || !userEmail) {
  console.error('Error: Missing environment variables. Make sure GEMINI_API_KEY, RESEND_API_KEY, and USER_EMAIL are set in .env.');
  process.exit(1);
}

const AUTHOR_PROFILE_CLI =
  'Chris is a tech enthusiast, network engineer, and system builder who writes about technical topics, hardware, automation, software engineering, and finance.';

async function sendIdeasViaResend(ideasWithIds) {
  console.log(`Sending email to ${userEmail} via Resend...`);
  const resend = new Resend(resendKey);
  const dashboardUrl = process.env.DASHBOARD_URL || 'http://localhost:5000';
  const htmlContent = buildIdeasEmailHtml({ ideas: ideasWithIds, dashboardUrl });

  await resend.emails.send({
    from: senderEmail,
    to: userEmail,
    subject: `💡 Blog Post Ideas for ${new Date().toLocaleDateString()} (CLI)`,
    html: htmlContent,
  });
}

async function run() {
  console.log('Starting daily blog ideas generation task...');

  try {
    const existingPosts = getExistingPostsContext(BLOG_CONTENT_PATH, 10);
    const prompt = buildIdeasPrompt({
      existingPosts,
      authorProfile: AUTHOR_PROFILE_CLI,
    });

    const result = await retryCall(
      () => generateGeminiTextWithFallback({ apiKey: geminiKey, prompt, isJson: true }),
      3,
      2000
    );
    const parsedData = JSON.parse(cleanJsonFence(result.response.text()));
    const ideasWithIds = appendIdeasToFile(DATA_DIR, parsedData.ideas, 50);
    console.log('Successfully generated 3 ideas and appended to data/ideas.json');

    await sendIdeasViaResend(ideasWithIds);
    console.log('✅ Daily ideas successfully generated and emailed!');
  } catch (error) {
    console.error('❌ Error executing daily task:', error);
    process.exit(1);
  }
}

run();
