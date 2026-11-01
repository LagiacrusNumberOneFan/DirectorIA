import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRunwayTask, downloadRunwayOutput, getRunwayTask } from '../../lib/runway-provider.mjs';

const jobs = new Map();
const RETENTION_MS = 60 * 60 * 1000;
const RATIOS = new Set(['1280:720', '720:1280', '940:940']);
const TARGET_DURATION_SECONDS = 30;
const EXACT_DURATION_TOLERANCE_SECONDS = 0.001;
const MAX_TRIMMABLE_OVERRUN_SECONDS = 0.5;
const TARGET_FRAME_RATE = 24;
const ffmpegPath = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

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

export function isFfmpegAvailable() {
  try {
    const result = spawnSync(ffmpegPath(), ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    return !result.error && result.status === 0;
  } catch {
    return false;
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 5 * 60 * 1000);
    timeout.unref?.();
    const fail = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
    child.once('error', error => {
      if (error.code === 'ENOENT') return fail(new Error('No se encontró FFmpeg. Instálalo y configura FFMPEG_PATH antes de renderizar para ajustar el MP4 a 30 segundos.'));
      fail(new Error('No se pudo iniciar FFmpeg para ajustar la duración del video.'));
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (timedOut) return reject(new Error('FFmpeg excedió el tiempo máximo de cinco minutos.'));
      if (code !== 0) {
        console.error(`FFmpeg terminó con código ${code}: ${stderr.slice(-1000)}`);
        return reject(new Error('FFmpeg no pudo normalizar el MP4. Revisa la instalación y vuelve a intentarlo.'));
      }
      resolve();
    });
  });
}

async function normalizeMp4Duration(input, directory) {
  const inputPath = join(directory, 'runway-source.mp4');
  const outputPath = join(directory, 'directoria-30-segundos.mp4');
  await writeFile(inputPath, input, { flag: 'wx' });
  await runFfmpeg([
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', inputPath,
    '-map', '0:v:0', '-map', '0:a?',
    '-t', String(TARGET_DURATION_SECONDS),
    '-r', String(TARGET_FRAME_RATE), '-vsync', 'cfr', '-frames:v', String(TARGET_DURATION_SECONDS * TARGET_FRAME_RATE),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', outputPath
  ]);
  const normalized = await readFile(outputPath);
  const duration = mp4Duration(normalized);
  if (Math.abs(duration - TARGET_DURATION_SECONDS) > EXACT_DURATION_TOLERANCE_SECONDS) {
    throw new Error(`FFmpeg devolvió un MP4 de ${duration.toFixed(3)} segundos; no se marcará como exacto.`);
  }
  await rm(inputPath, { force: true });
  return { filePath: outputPath, duration };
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
    const sourceDuration = mp4Duration(video);
    if (sourceDuration < TARGET_DURATION_SECONDS - EXACT_DURATION_TOLERANCE_SECONDS || sourceDuration > TARGET_DURATION_SECONDS + MAX_TRIMMABLE_OVERRUN_SECONDS) {
      throw new Error(`El archivo de Runway dura ${sourceDuration.toFixed(3)} segundos. Solo se ajustan excesos de hasta ${MAX_TRIMMABLE_OVERRUN_SECONDS} s; este resultado no se marcará como render completado.`);
    }
    const directory = await mkdtemp(join(tmpdir(), 'directoria-render-'));
    let filePath = join(directory, 'directoria-30-segundos.mp4');
    let duration = sourceDuration;
    try {
      if (Math.abs(sourceDuration - TARGET_DURATION_SECONDS) <= EXACT_DURATION_TOLERANCE_SECONDS) {
        await writeFile(filePath, video, { flag: 'wx' });
      } else {
        if (!isFfmpegAvailable()) throw new Error('Runway devolvió un MP4 ligeramente más largo de 30 segundos y FFmpeg no está instalado. No se conservará como final ni se volverá a generar. Instala FFmpeg y configura FFMPEG_PATH para futuras generaciones.');
        const normalized = await normalizeMp4Duration(video, directory);
        filePath = normalized.filePath;
        duration = normalized.duration;
      }
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    job.filePath = filePath; job.directory = directory; job.duration = duration;
    job.status = 'succeeded'; job.completedAt = Date.now();
  } catch (error) {
    job.status = 'failed'; job.error = error.message || 'Runway no pudo completar el render.'; job.completedAt = Date.now();
    console.error(`Falló el render ${job.id}: ${job.error}`);
  }
}

export async function createRenderJob(body) {
  const story = validateRequest(body);
  if (!isFfmpegAvailable()) throw new RenderRequestError(503, 'Render bloqueado para evitar un cobro que quizá no pueda convertirse a 30 segundos exactos. Instala FFmpeg y configura FFMPEG_PATH en .env; todavía no se envió ninguna tarea a Runway.');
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
