import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createRunwayTask, downloadRunwayOutput, getRunwayTask } from '../../lib/runway-provider.mjs';

const jobs = new Map();
const RETENTION_MS = 60 * 60 * 1000;
const RATIOS = new Set(['1280:720', '720:1280', '940:940']);

export class RenderRequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function validateRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RenderRequestError(400, 'Solicitud de render inválida.');
  if (body.consent !== true) throw new RenderRequestError(400, 'Confirma el costo estimado antes de iniciar el render.');
  if (!RATIOS.has(body.ratio)) throw new RenderRequestError(400, 'Selecciona una relación de aspecto compatible.');
  if (!Array.isArray(body.scenes) || body.scenes.length !== 5) throw new RenderRequestError(400, 'El render requiere las cinco escenas del storyboard.');
  const intervals = [[0, 5], [5, 12], [12, 20], [20, 25], [25, 30]];
  const scenes = body.scenes.map((scene, index) => {
    if (!scene || scene.start !== intervals[index][0] || scene.end !== intervals[index][1]) throw new RenderRequestError(400, 'Las escenas deben cubrir exactamente 30 segundos sin huecos ni solapamientos.');
    const text = value => typeof value === 'string' ? value.trim().slice(0, 1000) : '';
    const title = text(scene.title), visual = text(scene.visual), transition = text(scene.transition);
    if (!title || !visual) throw new RenderRequestError(400, `Falta el título o la dirección visual de la escena ${index + 1}.`);
    return { start: scene.start, end: scene.end, title, visual, transition };
  });
  const centralTakeaway = typeof body.centralTakeaway === 'string' ? body.centralTakeaway.trim().slice(0, 500) : '';
  if (!centralTakeaway) throw new RenderRequestError(400, 'El storyboard no incluye una idea central.');
  return { ratio: body.ratio, scenes, centralTakeaway };
}

function compilePrompt(story) {
  const scenes = story.scenes.map((scene, index) => `Scene ${index + 1} (${scene.start}-${scene.end}s): ${scene.title}. Visual: ${scene.visual}${scene.transition ? ` Transition: ${scene.transition}` : ''}`).join('\n');
  return [
    'Create one coherent 30-second cinematic explainer video. Show the following visual progression in order, with consistent style and continuity.',
    `Central idea to communicate visually: ${story.centralTakeaway}`,
    scenes,
    'Use original imagery that explains the concept. Do not display written prompts, captions, subtitles, logos, UI text, or quote the request. Use subtle nonverbal ambient sound and music; do not speak dialogue because the reviewed narration is not being synthesized or synchronized in this render.'
  ].join('\n\n').slice(0, 10_900);
}

function mp4Duration(buffer) {
  function box(start, end, name) {
    let offset = start;
    while (offset + 8 <= end) {
      let size = buffer.readUInt32BE(offset);
      const type = buffer.toString('ascii', offset + 4, offset + 8);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) return null;
        const extended = buffer.readBigUInt64BE(offset + 8);
        if (extended > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        size = Number(extended); header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) return null;
      if (type === name) return { offset, size, header };
      offset += size;
    }
    return null;
  }
  const moov = box(0, buffer.length, 'moov');
  if (!moov) throw new Error('El MP4 no contiene metadatos de duración verificables.');
  const mvhd = box(moov.offset + moov.header, moov.offset + moov.size, 'mvhd');
  if (!mvhd) throw new Error('El MP4 no contiene una duración verificable.');
  const data = mvhd.offset + mvhd.header;
  const version = buffer[data];
  const scaleAt = data + (version === 1 ? 20 : 12);
  if (mvhd.offset + mvhd.size < scaleAt + (version === 1 ? 12 : 8)) throw new Error('Los metadatos del MP4 están incompletos.');
  const timescale = buffer.readUInt32BE(scaleAt);
  const duration = version === 1 ? Number(buffer.readBigUInt64BE(scaleAt + 4)) : buffer.readUInt32BE(scaleAt + 4);
  if (!timescale || !Number.isFinite(duration)) throw new Error('El MP4 no tiene una duración válida.');
  return duration / timescale;
}

function publicJob(job) {
  return { id: job.id, status: job.status, providerStatus: job.providerStatus || null, error: job.error || null, duration: job.duration || null, downloadUrl: job.status === 'succeeded' ? `/api/render/${job.id}/download` : null };
}

async function processJob(job, providerTaskId) {
  try {
    const deadline = Date.now() + 20 * 60 * 1000;
    let task;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      task = await getRunwayTask(providerTaskId);
      job.providerStatus = task.status || 'RUNNING';
      if (['SUCCEEDED', 'FAILED', 'CANCELED'].includes(task.status)) break;
    }
    if (!task || !['SUCCEEDED', 'FAILED', 'CANCELED'].includes(task.status)) throw new Error('Runway tardó demasiado. Comprueba el estado en Runway antes de volver a intentarlo.');
    if (task.status !== 'SUCCEEDED') throw new Error(`Runway terminó la tarea con estado ${task.status}.`);
    const outputUrl = Array.isArray(task.output) ? task.output.find(value => typeof value === 'string') : null;
    if (!outputUrl) throw new Error('Runway terminó la tarea sin devolver un archivo de video.');
    job.status = 'downloading';
    const video = await downloadRunwayOutput(outputUrl);
    const duration = mp4Duration(video);
    if (Math.abs(duration - 30) > 0.01) throw new Error(`El archivo de Runway dura ${duration.toFixed(3)} segundos, no exactamente 30. No se marcará como render completado.`);
    const directory = await mkdtemp(join(tmpdir(), 'directoria-render-'));
    const filePath = join(directory, `${job.id}.mp4`);
    await writeFile(filePath, video, { flag: 'wx' });
    job.filePath = filePath; job.directory = directory; job.duration = duration;
    job.status = 'succeeded'; job.completedAt = Date.now();
  } catch (error) {
    job.status = 'failed'; job.error = error.message || 'Runway no pudo completar el render.'; job.completedAt = Date.now();
    console.error(`Falló el render ${job.id}: ${job.error}`);
  }
}

export async function createRenderJob(body) {
  const story = validateRequest(body);
  let providerTaskId;
  try { providerTaskId = await createRunwayTask({ promptText: compilePrompt(story), ratio: story.ratio }); }
  catch (error) { throw new RenderRequestError(502, error.message || 'No se pudo iniciar una tarea en Runway.'); }
  const job = { id: randomUUID(), status: 'processing', providerStatus: 'PENDING', createdAt: Date.now() };
  jobs.set(job.id, job);
  void processJob(job, providerTaskId);
  return publicJob(job);
}

export async function getRenderJob(id) {
  for (const [jobId, job] of jobs) {
    if (!job.completedAt || Date.now() - job.completedAt < RETENTION_MS) continue;
    jobs.delete(jobId);
    if (job.directory) await rm(job.directory, { recursive: true, force: true });
  }
  const job = jobs.get(id);
  return job ? publicJob(job) : null;
}

export async function getRenderFile(id) {
  const job = jobs.get(id);
  if (!job || job.status !== 'succeeded' || !job.filePath) return null;
  return job.filePath;
}
