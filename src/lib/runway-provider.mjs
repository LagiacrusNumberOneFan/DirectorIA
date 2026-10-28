const API_BASE = 'https://api.dev.runwayml.com/v1';
const API_VERSION = '2024-11-06';

function headers() {
  const key = process.env.RUNWAYML_API_SECRET;
  if (!key) throw new Error('Falta RUNWAYML_API_SECRET en .env.');
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'X-Runway-Version': API_VERSION
  };
}

async function readApiResponse(response) {
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) {
    console.error(`Runway API devolvió HTTP ${response.status}.`);
    if (response.status === 401 || response.status === 403) throw new Error('Runway rechazó la clave o los permisos del proyecto. Revisa RUNWAYML_API_SECRET.');
    if (response.status === 429) throw new Error('Runway rechazó la solicitud por límite o créditos insuficientes. Revisa tu proyecto y saldo.');
    throw new Error(`Runway no pudo completar la solicitud (HTTP ${response.status}).`);
  }
  return data;
}

export async function createRunwayTask({ promptText, ratio }) {
  const response = await fetch(`${API_BASE}/text_to_video`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ model: 'kling_4', promptText, ratio, duration: 30 }),
    signal: AbortSignal.timeout(60_000)
  });
  const data = await readApiResponse(response);
  if (typeof data.id !== 'string' || !data.id) throw new Error('Runway no devolvió un identificador de tarea.');
  return data.id;
}

export async function getRunwayTask(taskId) {
  const response = await fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}`, {
    headers: headers(),
    signal: AbortSignal.timeout(30_000)
  });
  return readApiResponse(response);
}

export async function downloadRunwayOutput(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Runway devolvió una dirección de video inválida.'); }
  if (parsed.protocol !== 'https:') throw new Error('Runway devolvió una dirección de video no segura.');
  const response = await fetch(parsed, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('No se pudo descargar el resultado desde Runway.');
  const type = response.headers.get('content-type') || '';
  if (!type.toLowerCase().includes('video/mp4') && !parsed.pathname.toLowerCase().endsWith('.mp4')) {
    throw new Error('Runway no devolvió un archivo MP4 reconocible.');
  }
  return Buffer.from(await response.arrayBuffer());
}

