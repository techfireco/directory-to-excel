import fs from 'node:fs/promises';
import { DirectoryEntry, NormalizedBox, UnclearFieldKey } from '../../../shared/types.js';
import { validateDirectoryEntry } from '../parser/validator.js';

interface AiRawRow {
  companyName?: string;
  officeLocation?: string;
  phone1?: string;
  phone2?: string;
  routeArea?: string;
  reviewNote?: string;
  unclearFields?: string[];
}

interface AiResponsePayload {
  pageHeading?: string | null;
  pageIdentifier?: string | null;
  entries?: AiRawRow[];
}

const EXTRACTION_PROMPT = `You are extracting rows from a photo or scan of a printed transport directory into structured JSON.
Follow ALL rules strictly:
1. Create one entry per printed company line in exact top-to-bottom order. Never borrow a value from the line above or below.
2. Do NOT include the top page banner/heading or bottom page identifier (like "AHD - 40") as company entries. Instead return them in "pageHeading" and "pageIdentifier".
3. Extract exact fields:
   - companyName
   - officeLocation (keep separate from route/service area)
   - phone1 (string of digits, preserving leading zeroes)
   - phone2 (string of digits, or "" if genuinely absent)
   - routeArea (keep all route destinations together in one string)
   - unclearFields (array of any unclear field keys from: "companyName", "officeLocation", "phone1", "phone2", "routeArea")
   - reviewNote (specific note such as "Phone 2 unclear" if digits are unreadable)
4. Remove dotted leader separators and trim extra spaces, BUT preserve printed spellings, typos, and abbreviations (do NOT correct "GUJRAT" to "GUJARAT", "JATEPUR" to "JETALPUR", "BRAHAMNI ROADINES", etc.).
5. Preserve repeated company names as separate rows (never merge duplicates).
6. Never guess an unreadable digit: if digits in a phone field are illegible, leave that phone string "" and add "Phone 1 unclear" or "Phone 2 unclear". If Phone 2 is genuinely absent, leave phone2 "" with no unclear flag.
7. Return ONLY valid JSON matching:
{
  "pageHeading": string | null,
  "pageIdentifier": string | null,
  "entries": [
    {
      "companyName": string,
      "officeLocation": string,
      "phone1": string,
      "phone2": string,
      "routeArea": string,
      "unclearFields": string[],
      "reviewNote": string
    }
  ]
}`;

const VALID_UNCLEAR_KEYS = new Set<UnclearFieldKey>([
  'companyName',
  'officeLocation',
  'phone1',
  'phone2',
  'routeArea',
]);

function normalizeAiPayload(
  payload: AiResponsePayload,
  imageId: string,
  imageName: string,
  rowBoxesByIndex?: Array<NormalizedBox | undefined>
): {
  entries: DirectoryEntry[];
  pageIdentifier: string | null;
  pageHeading: string | null;
} {
  if (!payload || !Array.isArray(payload.entries)) {
    throw new Error('Vision AI response did not contain an entries array.');
  }

  const pageIdentifier = payload.pageIdentifier ? String(payload.pageIdentifier).trim() : null;
  const pageHeading = payload.pageHeading ? String(payload.pageHeading).trim() : null;

  const entries = payload.entries.map((row, idx) => {
    const unclearFields = (Array.isArray(row.unclearFields) ? row.unclearFields : []).filter(
      (k): k is UnclearFieldKey => VALID_UNCLEAR_KEYS.has(k as UnclearFieldKey)
    );
    return validateDirectoryEntry(
      {
        id: `${imageId}-row-${idx + 1}`,
        companyName: row.companyName ?? '',
        officeLocation: row.officeLocation ?? '',
        phone1: row.phone1 ?? '',
        phone2: row.phone2 ?? '',
        routeArea: row.routeArea ?? '',
        sourcePage: pageIdentifier ?? imageName,
        reviewNote: row.reviewNote ?? '',
        unclearFields,
        imageId,
        imageName,
        rowBox: rowBoxesByIndex?.[idx],
      },
      pageIdentifier
    );
  });

  return { entries, pageIdentifier, pageHeading };
}

function extractJsonBlock(text: string): AiResponsePayload {
  const cleaned = text.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonStr = fenceMatch ? fenceMatch[1].trim() : cleaned;
  return JSON.parse(jsonStr) as AiResponsePayload;
}

export async function extractWithGeminiVision(
  imagePath: string,
  mimeType: string,
  imageId: string,
  imageName: string
): Promise<{
  entries: DirectoryEntry[];
  pageIdentifier: string | null;
  pageHeading: string | null;
}> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const imgBytes = await fs.readFile(imagePath);
  const base64 = imgBytes.toString('base64');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: EXTRACTION_PROMPT },
            { inline_data: { mime_type: mimeType, data: base64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini Vision API failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('Gemini Vision API returned an empty response.');
  }

  const payload = extractJsonBlock(rawText);
  return normalizeAiPayload(payload, imageId, imageName);
}

export async function extractWithOpenAiVision(
  imagePath: string,
  mimeType: string,
  imageId: string,
  imageName: string
): Promise<{
  entries: DirectoryEntry[];
  pageIdentifier: string | null;
  pageHeading: string | null;
}> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not configured on the server.');
  }

  const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  const imgBytes = await fs.readFile(imagePath);
  const dataUrl = `data:${mimeType};base64,${imgBytes.toString('base64')}`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: EXTRACTION_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI Vision API failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawText = data.choices?.[0]?.message?.content;
  if (!rawText) {
    throw new Error('OpenAI Vision API returned an empty response.');
  }

  const payload = extractJsonBlock(rawText);
  return normalizeAiPayload(payload, imageId, imageName);
}
