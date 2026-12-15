import * as dotenv from 'dotenv';
import{ GoogleGenAI } from "@google/genai"; 
import fs from 'fs';

dotenv.config();

const GEMINI_API_KEY = process.env.GEMINI_API_KEY!;
const ai = new GoogleGenAI({apiKey:GEMINI_API_KEY});
const GEMINI_MODEL = process.env.GEMINI_MODEL!;



// Read file asynchronously with callback
fs.readFile( 'job.txt', 'utf8', async (err, data)  => {
  try{
if (err) {
    console.error('Error reading file:', err);
    return;
  }
  const response = 
  await ai.models.generateContent({model:GEMINI_MODEL, contents:`list the ke skills and requirements in this job description ${data}`});

  console.log('Key Skills:', response.text);
  }
  catch (error) {
    console.error('Error generating content:', error);
  }
  
});

