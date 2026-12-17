import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "15mb" }));

const apiKey = [process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY]
  .map(value => value?.trim())
  .find(value => value && !/^your_gemini_api_key/i.test(value));
const aiClient = apiKey ? new GoogleGenAI({
  apiKey,
  httpOptions: { apiVersion: "v1beta", timeout: 12000, retryOptions: { attempts: 1 } }
}) : null;

const flashModel = "gemini-3.5-flash-lite";
const chatModel = process.env.GEMINI_MODEL?.trim() || flashModel;
const audioModel = process.env.GEMINI_AUDIO_MODEL?.trim() || chatModel;
// Load the speech engine once, only when the browser needs a server voice.
async function loadSpeech() {
  const { createEspeak, encodeWav } = await import("@spelling-creator/spellophone");
  return { engine: await createEspeak(), encodeWav };
}
let speech: ReturnType<typeof loadSpeech> | undefined;

function statusOf(err: unknown) {
  return Number((err as { status?: number } | null)?.status) || 0;
}

// Retry only unavailable models. Never repeat quota or authentication failures.
async function generate(request: Parameters<GoogleGenAI["models"]["generateContent"]>[0]) {
  if (!aiClient) throw new Error("Missing Gemini key");
  const fallback = request.model === flashModel ? "gemini-3.1-flash-lite" : flashModel;
  const run = async (model: string, timeout: number) => {
    const started = Date.now();
    const signal = AbortSignal.timeout(timeout);
    try {
      const response = await aiClient.models.generateContent({
        ...request, model,
        config: { ...request.config, abortSignal: signal }
      });
      console.info("Gemini response", { model, ms: Date.now() - started });
      return response;
    } catch (err) {
      const timedOut = signal.aborted || (err instanceof Error && /timeout|timed out|aborted/i.test(err.message));
      const status = timedOut ? 504 : statusOf(err);
      console.warn("Gemini attempt failed", { model, status, ms: Date.now() - started });
      if (timedOut) throw Object.assign(new Error("Gemini timeout"), { status });
      throw err;
    }
  };

  try {
    return await run(request.model, 8000);
  } catch (err) {
    if (![404, 502, 503, 504].includes(statusOf(err))) throw err;
    return run(fallback, 12000);
  }
}

function assistantError(res: express.Response, err: unknown, model: string) {
  const status = statusOf(err);
  console.error("Gemini request failed", { primaryModel: model, status });
  if (status === 504) {
    return res.status(504).json({ error: "The AI took too long to respond. Please try again." });
  }
  if (status === 503) {
    return res.status(503).json({ error: "Gemini is temporarily unavailable. Please try again in a minute." });
  }
  if (status === 429) return res.status(429).json({ error: "Gemini quota exceeded. Please try again later." });
  if (status === 401 || status === 403 || (err instanceof Error && /API_KEY_INVALID|API key not valid/i.test(err.message))) {
    return res.status(503).json({ error: "Gemini denied access. Check the server API key and model permissions." });
  }
  if (status === 404) return res.status(503).json({ error: "Gemini model unavailable. Check the server model settings." });
  return res.status(502).json({ error: "Gemini could not complete the request. Please try again." });
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  kn: "Kannada (ಕನ್ನಡ)",
  hi: "Hindi (हिंदी)",
  ta: "Tamil (தமிழ்)",
  te: "Telugu (తెలుగు)",
  mr: "Marathi (मराठी)"
};

// Crop Suggestion API
app.post("/api/predict-crop", (req, res) => {
  const {
    nitrogen = 60,
    phosphorus = 45,
    potassium = 40,
    ph = 6.5,
    season = "Kharif",
    availableWater = "Medium"
  } = req.body;

  const N = Number(nitrogen);
  const P = Number(phosphorus);
  const K = Number(potassium);
  const pHVal = Number(ph);

  const crops = [
    {
      name: "Finger Millet / Ragi (ರಾಗಿ)",
      category: "Nutri-Cereal Millet",
      suitabilityScore: 94,
      growingDuration: "105 - 120 Days",
      waterRequirement: "Low (400 - 500 mm)",
      idealSoil: "Red Loamy Soil, Well-Drained",
      expectedYield: "14 - 18 Quintals / Acre",
      marketDemand: "High" as const,
      description: "Drought-resilient superfood crop ideal for red loamy soil & monsoon weather.",
      tips: [
        "Sow with 4:2 ratio intercropping with Pigeonpea (Tur Dal).",
        "Requires minimal chemical fertilizer; apply Farmyard Manure.",
        "Harvest when earheads turn golden brown."
      ],
      npkRequirement: { n: 50, p: 35, k: 30, ph: "5.5 - 7.5" }
    },
    {
      name: "Maize / Corn (ಮೆಕ್ಕೆಜೋಳ)",
      category: "Coarse Grain",
      suitabilityScore: 88,
      growingDuration: "95 - 110 Days",
      waterRequirement: "Medium (500 - 650 mm)",
      idealSoil: "Deep Sandy Loam",
      expectedYield: "28 - 35 Quintals / Acre",
      marketDemand: "High" as const,
      description: "High yielding cereal crop with strong APMC market demand.",
      tips: [
        "Top-dress Urea at 30 days and 50 days after sowing.",
        "Ensure field drainage to prevent waterlogging.",
        "Monitor for Fall Armyworm during early whorl stage."
      ],
      npkRequirement: { n: 100, p: 50, k: 40, ph: "6.0 - 7.8" }
    },
    {
      name: "Hybrid Tomato (ಟೊಮೆಟೊ)",
      category: "Horticulture Vegetable",
      suitabilityScore: 85,
      growingDuration: "120 - 130 Days",
      waterRequirement: "Medium (600 mm - Drip Preferred)",
      idealSoil: "Rich Loam with good organic matter",
      expectedYield: "20 - 28 Tons / Acre",
      marketDemand: "High" as const,
      description: "Short duration cash crop with quick market returns.",
      tips: [
        "Adopt staking with GI wire to elevate fruits from soil.",
        "Foliar spray of Calcium Nitrate prevents Blossom End Rot.",
        "Use yellow sticky traps to catch whiteflies."
      ],
      npkRequirement: { n: 120, p: 60, k: 60, ph: "6.0 - 7.0" }
    },
    {
      name: "Paddy / Rice (ಭತ್ತ)",
      category: "Cereal Grain",
      suitabilityScore: 80,
      growingDuration: "135 - 150 Days",
      waterRequirement: "High (1200 - 1400 mm)",
      idealSoil: "Clay & Clay Loam",
      expectedYield: "22 - 26 Quintals / Acre",
      marketDemand: "Stable" as const,
      description: "Staple food grain crop suitable for canal-irrigated regions.",
      tips: [
        "Maintain 3-5 cm water level during tillering stage.",
        "Apply Zinc Sulphate @ 10 kg/acre if leaves turn rusty.",
        "Drain field 10 days prior to harvest."
      ],
      npkRequirement: { n: 110, p: 50, k: 50, ph: "5.5 - 7.0" }
    }
  ];

  if (N < 40) {
    crops[0].suitabilityScore = Math.min(99, crops[0].suitabilityScore + 4);
  }
  if (pHVal < 6.0) {
    crops[0].suitabilityScore = Math.min(99, crops[0].suitabilityScore + 2);
  }
  if (availableWater === "High") {
    crops[3].suitabilityScore = Math.min(97, crops[3].suitabilityScore + 12);
  }

  const sorted = [...crops].sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  res.json({
    bestCrop: sorted[0],
    alternativeCrops: sorted.slice(1),
    soilAnalysisNotes: `Soil NPK (${N}-${P}-${K}) and pH (${pHVal}) match ${sorted[0].name} for ${season} season with ${availableWater} water availability.`
  });
});

// Weather API
app.get("/api/weather", (req, res) => {
  const city = (req.query.city as string) || "Mandya, Karnataka";

  res.json({
    city,
    temp: 28,
    condition: "Partly Cloudy",
    humidity: 65,
    windSpeed: 14,
    rainProbability: 40,
    uvIndex: 7,
    sunrise: "06:12 AM",
    sunset: "06:44 PM",
    forecast: [
      { day: "Today", tempMax: 29, tempMin: 20, condition: "Partly Cloudy", rainProb: 40, icon: "cloud-sun" },
      { day: "Tomorrow", tempMax: 27, tempMin: 19, condition: "Light Rain Expected", rainProb: 75, icon: "cloud-rain" },
      { day: "Wed", tempMax: 26, tempMin: 18, condition: "Thunderstorms", rainProb: 80, icon: "cloud-lightning" },
      { day: "Thu", tempMax: 30, tempMin: 21, condition: "Sunny / Clear", rainProb: 15, icon: "sun" },
      { day: "Fri", tempMax: 31, tempMin: 22, condition: "Clear Sky", rainProb: 10, icon: "sun" },
      { day: "Sat", tempMax: 29, tempMin: 20, condition: "Partly Cloudy", rainProb: 25, icon: "cloud-sun" },
      { day: "Sun", tempMax: 28, tempMin: 19, condition: "Overcast Breeze", rainProb: 35, icon: "wind" }
    ],
    farmerAdvice: [
      "Rain expected tomorrow afternoon — delay chemical fertilizer or pesticide sprays.",
      "High daytime relative humidity (65%) — monitor paddy fields for Blast fungus.",
      "Optimal temperatures (28°C) for transplanting tomato seedlings."
    ]
  });
});

// Disease Detection API
app.post("/api/disease-detection", (req, res) => {
  const { crop = "Tomato" } = req.body;

  res.json({
    diseaseName: "Early Blight (Alternaria solani)",
    affectedCrop: crop,
    confidence: 93.5,
    symptoms: [
      "Concentric ring dark brown spots on lower mature leaves.",
      "Yellow halo surrounding brown leaf lesions.",
      "Premature leaf drop leading to fruit sunburn."
    ],
    prevention: [
      "Maintain crop rotation with non-solanaceous crops (e.g. Maize, Legumes).",
      "Avoid overhead sprinkler irrigation to reduce foliage wetness duration.",
      "Remove and destroy infected lower leaves immediately."
    ],
    suggestedTreatment: {
      chemical: "Foliar spray of Mancozeb 75% WP @ 2.5 g/liter OR Chlorothalonil @ 2 g/liter water.",
      organic: "Spray 5% Neem seed kernel extract (NSKE) or Copper Hydroxide (2 g/L) twice at 10-day intervals.",
      dosage: "150-200 Liters spray solution per acre."
    },
    contactExpertNotice: "Contact Krishi Vigyan Kendra (KVK) or Kisan Call Center Hotline: 1800-180-1551 for free expert diagnosis.",
    isDemo: true
  });
});

// Irrigation Assistant API
app.post("/api/irrigation", (req, res) => {
  const { soilMoisture = 35, landArea = 2 } = req.body;

  const moisture = Number(soilMoisture);
  let status: "Critical" | "Optimal" | "Delay Needed" = "Optimal";
  let waterLitersPerAcre = 12000;
  let frequencyDays = 3;

  if (moisture < 40) {
    status = "Critical";
    waterLitersPerAcre = 16000;
    frequencyDays = 2;
  } else if (moisture > 70) {
    status = "Delay Needed";
    waterLitersPerAcre = 0;
    frequencyDays = 5;
  }

  const totalVolume = waterLitersPerAcre * Number(landArea);

  res.json({
    status,
    waterVolumeLiters: totalVolume,
    frequencyDays,
    methodRecommendation: "Drip Irrigation with 2.0 LPH emitters spaced at 30 cm",
    tips: [
      "Water between 6:00 AM - 8:00 AM to minimize evaporation.",
      "Use organic straw mulching to conserve up to 30% soil moisture.",
      "Check lateral pipes for clogging every 15 days."
    ],
    rainAlert: "Light rain forecast in 24 hours — check soil moisture before turning on pump."
  });
});

// Fertilizer Guide API
app.post("/api/fertilizer", (_req, res) => {
  res.json({
    deficiencies: [
      "Nitrogen level is 25% below optimal requirement — causes leaf yellowing.",
      "Phosphorus is slightly low — essential for root expansion."
    ],
    recommendedCategory: "NPK Balanced + Micro-Nutrients",
    chemicalFertilizers: [
      { name: "Urea (46% N)", quantityKgPerAcre: 35, timing: "Split dose at 30 days after sowing" },
      { name: "DAP (18:46:0)", quantityKgPerAcre: 25, timing: "Apply near root zone during weeding" },
      { name: "MOP (60% K)", quantityKgPerAcre: 20, timing: "At flowering stage" }
    ],
    organicAlternatives: [
      { name: "Neem Coated Cake", quantityKgPerAcre: 100, benefits: "Enhances Nitrogen absorption & repels soil nematodes" },
      { name: "Vermicompost", quantityKgPerAcre: 500, benefits: "Supplies humic acid and improves soil structure" }
    ],
    generalGuidance: [
      "Apply chemical fertilizers when soil has adequate moisture.",
      "Do not mix Urea directly with Single Super Phosphate (SSP)."
    ]
  });
});

// Market Prices API
app.get("/api/market-prices", (_req, res) => {
  res.json([
    {
      id: "m-1",
      cropName: "Finger Millet / Ragi",
      currentPrice: 3450,
      previousPrice: 3200,
      marketLocation: "Mandya APMC",
      priceTrendPercent: 7.8,
      bestSellingPeriod: "Next 2 Weeks (High Demand)",
      history: [
        { month: "May", price: 3100 },
        { month: "Jun", price: 3150 },
        { month: "Jul", price: 3200 },
        { month: "Aug", price: 3450 }
      ]
    },
    {
      id: "m-2",
      cropName: "Hybrid Tomato",
      currentPrice: 2800,
      previousPrice: 2400,
      marketLocation: "Kolar / Bengaluru APMC",
      priceTrendPercent: 16.6,
      bestSellingPeriod: "Immediate Sale Recommended",
      history: [
        { month: "May", price: 1800 },
        { month: "Jun", price: 2100 },
        { month: "Jul", price: 2400 },
        { month: "Aug", price: 2800 }
      ]
    },
    {
      id: "m-3",
      cropName: "Maize / Corn",
      currentPrice: 2250,
      previousPrice: 2200,
      marketLocation: "Davanagere APMC",
      priceTrendPercent: 2.2,
      bestSellingPeriod: "Stable — Hold for 1 Month",
      history: [
        { month: "May", price: 2100 },
        { month: "Jun", price: 2150 },
        { month: "Jul", price: 2200 },
        { month: "Aug", price: 2250 }
      ]
    },
    {
      id: "m-4",
      cropName: "Paddy / Rice (Sona Masoori)",
      currentPrice: 2900,
      previousPrice: 2850,
      marketLocation: "Raichur APMC",
      priceTrendPercent: 1.7,
      bestSellingPeriod: "Steady APMC Rate",
      history: [
        { month: "May", price: 2750 },
        { month: "Jun", price: 2800 },
        { month: "Jul", price: 2850 },
        { month: "Aug", price: 2900 }
      ]
    }
  ]);
});

// AI Farmer Assistant Chatbot API
app.post("/api/chatbot", async (req, res) => {
  const { message, language = "en" } = req.body ?? {};
  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ error: "Enter a farming question." });
  }
  const targetLang = LANGUAGE_NAMES[language] || "English";

  if (!aiClient) {
    return res.status(503).json({
      error: "Gemini API key is not configured on the server. Set GEMINI_API_KEY and restart the server."
    });
  }

  try {
    const systemInstruction = `You are 'AI Krishi Mitra', an expert agricultural scientist and practical farmer advisor in India.
Provide concise, practical, clear farming guidance regarding crops, soil NPK health, drip irrigation, pest & disease control, fertilizers, and APMC markets.
CRITICAL: You MUST write your entire response strictly in ${targetLang} using its native script (unless English is requested). Answer in 2-4 short sentences unless the farmer asks for detail. Keep responses clear and easy to read aloud for voice playback (avoid excessive symbols).`;

    const spokenStyle = language === "en" ? "" :
      " Use simple spoken words in the requested language. Spell out units and abbreviations in the native script. Preserve exact quantities. Avoid Markdown and unnecessary English.";

    const response = await generate({
      model: chatModel,
      contents: message,
      config: {
        systemInstruction: systemInstruction + spokenStyle
      }
    });

    const reply = response.text?.trim();
    if (!reply) {
      return res.status(502).json({ error: "No response text returned from Gemini." });
    }
    return res.json({ reply });
  } catch (err) {
    return assistantError(res, err, chatModel);
  }
});

// Voice AI: Speech-to-Text Transcription
app.post("/api/voice/transcribe", async (req, res) => {
  const { audioBase64, mimeType = "audio/webm", language = "en" } = req.body;

  if (!aiClient) {
    return res.status(503).json({
      error: "Gemini API key is not configured for voice transcription."
    });
  }

  if (!audioBase64 || typeof audioBase64 !== "string") {
    return res.status(400).json({ error: "Missing audio data." });
  }

  const targetLang = LANGUAGE_NAMES[language] || "English";

  try {
    const response = await generate({
      model: audioModel,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: String(mimeType).split(";")[0].trim().replace(/^audio\/mp4$/, "audio/m4a"),
              data: audioBase64
            }
          },
          {
            text: language !== "en"
              ? `Transcribe the audio verbatim in its original language and script. The selected language is ${targetLang}. Keep every word and quantity. Do not turn statements into questions, infer missing words, translate or answer. If speech is unclear or absent, output only [unclear].`
              : `Transcribe this spoken agricultural question accurately. The speaker is likely speaking in ${targetLang}. Output only the transcribed text in the native script of ${targetLang} (or English if spoken in English), with no extra commentary.`
          }
        ]
      }
    });

    const transcript = (response.text || "").trim();
    if (!transcript || transcript.includes("[unclear]")) {
      return res.status(422).json({ error: "Could not hear clear speech. Please try speaking again." });
    }
    return res.json({ transcript });
  } catch (err) {
    return assistantError(res, err, audioModel);
  }
});

// Track availability separately so one unavailable voice model doesn't disable both.
const speechRetryAt = new Map<string, number>();
async function naturalSpeech(text: string, voice: string) {
  if (!aiClient) return;
  const models = new Set([process.env.GEMINI_TTS_MODEL?.trim() || "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]);
  const deadline = AbortSignal.timeout(5000);
  for (const model of models) {
    if (deadline.aborted || Date.now() < (speechRetryAt.get(model) ?? 0)) continue;
    try {
      const response = await aiClient.models.generateContent({
        model,
        contents: [{ role: "user", parts: [{
          text,
          speechMetadata: {
            style: `Read exactly as written in native ${LANGUAGE_NAMES[voice]}. Use clear everyday Indian pronunciation, a conversational pace, clear consonants and brief sentence pauses.`
          }
        }] }],
        config: {
          abortSignal: deadline,
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } }
        }
      });
      const data = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (data) {
        const header = Buffer.from(data.slice(0, 16), "base64");
        if (header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WAVE") return data;
      }
    } catch (err) {
      const status = statusOf(err);
      const cooldown = status === 429 ? 60_000 : [401, 403, 404].includes(status) ? 300_000 : 15_000;
      speechRetryAt.set(model, Date.now() + cooldown);
      console.warn("Voice model unavailable", { voice, model, status });
      if (status === 401 || status === 403) break;
    }
  }
}

// Raise quiet 16-bit PCM speech toward -15 dB RMS, with a soft knee on loud peaks.
// Walk chunks because generated WAVs can include metadata before the samples.
function levelSpeech(wav: Buffer) {
  let pcm = false;
  for (let pos = 12; pos + 8 <= wav.length;) {
    const tag = wav.toString("ascii", pos, pos + 4);
    const size = wav.readUInt32LE(pos + 4);
    pos += 8;
    if (pos + size > wav.length) break;
    if (tag === "fmt " && size >= 16) {
      pcm = wav.readUInt16LE(pos) === 1 && wav.readUInt16LE(pos + 14) === 16;
    }
    if (tag === "data" && pcm && size >= 2 && size % 2 === 0) {
      const samples = new Int16Array(wav.buffer, wav.byteOffset + pos, size / 2);
      let energy = 0;
      for (const x of samples) energy += x * x;
      const gain = Math.min(3, 5800 / Math.sqrt(energy / samples.length));
      if (gain <= 1) break;
      for (let i = 0; i < samples.length; i++) {
        const x = samples[i] * gain;
        samples[i] = Math.abs(x) <= 24000 ? x
          : Math.sign(x) * (24000 + 7600 * Math.tanh((Math.abs(x) - 24000) / 7600));
      }
      break;
    }
    pos += size + (size % 2);
  }
  return wav;
}

// Voice AI: Text-to-Speech
app.post("/api/voice/tts", async (req, res) => {
  const { text, language = "en" } = req.body ?? {};
  const cleanText = typeof text === "string" ? text
    .replace(/[*#_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200) : "";

  if (!cleanText) return res.status(400).json({ error: "Missing text to speak." });
  const voice = typeof language === "string" && Object.hasOwn(LANGUAGE_NAMES, language)
    ? language : "en";

  const sendAudio = (bytes: Buffer, source: string) => {
    const wav = voice === "en" ? bytes : levelSpeech(bytes);
    res.set("Cache-Control", "private, no-store");
    if (req.get("Accept") === "audio/wav") {
      return res.set("X-Voice-Source", source).type("audio/wav").send(wav);
    }
    return res.json({ audioBase64: wav.toString("base64"), mimeType: "audio/wav", source });
  };

  try {
    if (voice !== "en") {
      const audioBase64 = await naturalSpeech(cleanText, voice);
      if (audioBase64) return sendAudio(Buffer.from(audioBase64, "base64"), "natural");
    }
    const { engine, encodeWav } = await (speech ??= loadSpeech());
    // The engine shares voice state. Keep voice selection and synthesis synchronous.
    const { samples, sampleRate } = engine.synthesize(cleanText, {
      voice, rate: 155, ssml: false, phonemes: false, endPause: true
    });
    if (!samples.length) return res.status(422).json({ error: "No speakable text." });
    return sendAudio(Buffer.from(encodeWav(samples, sampleRate)), "basic");
  } catch {
    speech = undefined;
    console.error("Speech synthesis failed", { voice });
    return res.status(503).json({ error: "Voice is temporarily unavailable." });
  }
});

// START SERVER
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Smart Crop Suggestion Server running on http://localhost:${PORT}`);
  });
}

startServer();
