import { GoogleGenAI } from "@google/genai";
import fs from "node:fs";
import path from "node:path";

/**
 * Available NanoBanana models for image editing.
 * Source: https://ai.google.dev/gemini-api/docs/image-generation
 */
export const MODELS = {
  "gemini-3-pro-image-preview": {
    name: "NanoBanana Pro",
    description: "Máxima calidad. Ideal para resultados profesionales.",
    badge: "PRO",
  },
  "gemini-3.1-flash-image-preview": {
    name: "NanoBanana 2 (Flash)",
    description: "Alta eficiencia. Rápido y para alto volumen.",
    badge: "FLASH",
  },
  "gemini-2.5-flash-image": {
    name: "NanoBanana (Legacy)",
    description: "Velocidad y baja latencia.",
    badge: "FAST",
  },
};

/**
 * Creates a Gemini client wrapper for image editing.
 * @param {string} apiKey - Google Gemini API key
 * @returns {object} Client with editImage method
 */
export function createGeminiClient(apiKey) {
  const ai = new GoogleGenAI({ apiKey });

  /**
   * Edit an image using Gemini's NanoBanana image capabilities.
   * Follows the official API pattern from:
   * https://ai.google.dev/gemini-api/docs/image-generation
   *
   * @param {string} imagePath - Absolute path to the source image
   * @param {string} prompt - The editing instruction
   * @param {string} model - Model ID to use
   * @param {number} maxRetries - Maximum retry attempts
   * @returns {Promise<Buffer>} The edited image as a PNG buffer
   */
  async function editImage(imagePath, prompt, model = "gemini-3.1-flash-image-preview", maxRetries = 3) {
    const imageBuffer = fs.readFileSync(imagePath);
    const ext = path.extname(imagePath).toLowerCase();
    const mimeMap = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
    const mimeType = mimeMap[ext] || "image/png";
    const base64Image = imageBuffer.toString("base64");

    let lastError;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        // Official JS pattern: contents is an array of parts
        // See: https://ai.google.dev/gemini-api/docs/image-generation
        const response = await ai.models.generateContent({
          model,
          contents: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: base64Image,
              },
            },
          ],
        });

        // Extract image from response using official pattern:
        // response.candidates[0].content.parts
        if (response.candidates && response.candidates.length > 0) {
          const parts = response.candidates[0].content.parts;
          for (const part of parts) {
            if (part.inlineData) {
              return Buffer.from(part.inlineData.data, "base64");
            }
          }
        }

        throw new Error("No image was returned in the API response. The model may have returned only text.");
      } catch (error) {
        lastError = error;
        const msg = error.message || "";
        const isRateLimit = msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED");
        const isServerError = msg.includes("500") || msg.includes("503");

        if ((isRateLimit || isServerError) && attempt < maxRetries) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 30000);
          console.log(`  ⏳ Retry ${attempt}/${maxRetries} in ${delay / 1000}s...`);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw error;
      }
    }
    throw lastError;
  }

  /**
   * Lists available models to validate the API key works.
   * @returns {Promise<{valid: boolean, error?: string}>}
   */
  async function validateKey() {
    try {
      // Use a simple text-only request to validate the key
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: "Respond with just: OK",
      });
      return { valid: true };
    } catch (error) {
      return { valid: false, error: error.message };
    }
  }

  return { editImage, validateKey };
}
