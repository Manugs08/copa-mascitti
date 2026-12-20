import { Redis } from '@upstash/redis';
import { makeHandler } from '../lib/copa.js';

// Vercel agrega estas variables solas al conectar Upstash Redis desde la pestaña Storage.
const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

let handler;
export default async function (req, res) {
  if (!url || !token) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'Falta conectar la base de datos (Upstash Redis) en Vercel.' }));
  }
  handler ||= makeHandler(new Redis({ url, token, automaticDeserialization: false }), process.env);
  return handler(req, res);
}
