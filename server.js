const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3000;

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const OUTPUT_DIR = path.join(__dirname, 'outputs');
[UPLOAD_DIR, OUTPUT_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// تخزين على القرص (DiskStorage) لدعم ملفات حتى 1 جيجابايت دون استهلاك RAM
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ['.mp4', '.mov'].includes(ext) ? ext : '.mp4';
    const randomName = `${crypto.randomUUID()}${safeExt}`;
    cb(null, randomName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 }, // 1GB (1024 MB)
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.mp4', '.mov'].includes(ext)) return cb(null, true);
    cb(new Error('الصيغ المدعومة هي MP4 و MOV فقط.'));
  },
});

const jobs = new Map();

function safeUnlink(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    fs.unlink(filePath, () => {});
  }
}

function getDuration(filePath) {
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      (err, stdout) => {
        if (err) return resolve(0);
        const val = parseFloat(stdout.trim());
        resolve(Number.isFinite(val) ? val : 0);
      }
    );
  });
}

app.use(express.static(path.join(__dirname, 'public')));

// رفع الفيديو وبدء المعالجة
app.post('/api/upload', upload.single('video'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'لم يتم اختيار أي ملف فيديو.' });
  }

  const mode = req.body.mode === 'libx264' ? 'libx264' : 'libx265';
  const jobId = crypto.randomUUID();
  const inputPath = req.file.path;
  const outputPath = path.join(OUTPUT_DIR, `${jobId}.mp4`);

  const job = {
    id: jobId,
    status: 'processing',
    progress: 0,
    error: null,
    inputPath,
    outputPath,
    proc: null,
    clients: [],
  };
  jobs.set(jobId, job);

  // إرجاع رقم المهمة فورًا
  res.json({ jobId });

  const duration = await getDuration(inputPath);
  const effectiveDuration = duration > 0 ? duration * 2 : 0; // بسبب -itsscale 2

  const args = [
    '-y',
    '-itsscale', '2',
    '-i', inputPath,
    '-vf', 'fps=60,unsharp=3:3:0.4:3:3:0.4',
    '-c:v', mode,
  ];

  if (mode === 'libx265') {
    args.push('-tag:v', 'hvc1');
  }

  args.push(
    '-b:v', '10M',
    '-g', '60',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-colorspace', 'bt709',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-write_tmcd', '0',
    '-progress', 'pipe:1',
    '-nostats',
    outputPath
  );

  const notify = (data) => {
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    job.clients.forEach((client) => client.write(payload));
  };

  const ffmpeg = spawn('ffmpeg', args);
  job.proc = ffmpeg;

  let stderrBuf = '';
  ffmpeg.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
  });

  ffmpeg.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    const match = text.match(/out_time_ms=(\d+)/);
    if (match && effectiveDuration > 0) {
      const currentSec = parseInt(match[1], 10) / 1000000;
      const pct = Math.min(99, Math.round((currentSec / effectiveDuration) * 100));
      if (pct !== job.progress) {
        job.progress = pct;
        notify({ status: 'processing', progress: pct });
      }
    }
  });

  ffmpeg.on('error', (err) => {
    safeUnlink(inputPath);
    safeUnlink(outputPath);
    job.status = 'error';
    job.error =
      err.code === 'ENOENT'
        ? 'أداة FFmpeg غير مثبتة على السيرفر.'
        : `خطأ أثناء تشغيل FFmpeg: ${err.message}`;
    notify({ status: 'error', error: job.error });
  });

  ffmpeg.on('close', (code) => {
    safeUnlink(inputPath);
    if (job.status === 'cancelled') return;

    if (code === 0 && fs.existsSync(outputPath)) {
      job.status = 'done';
      job.progress = 100;
      notify({ status: 'done', progress: 100, downloadUrl: `/api/download/${jobId}` });

      // حذف الملف الناتج تلقائيًا بعد 15 دقيقة إذا لم يُحمّل
      setTimeout(() => {
        safeUnlink(outputPath);
        jobs.delete(jobId);
      }, 15 * 60 * 1000);
    } else {
      safeUnlink(outputPath);
      job.status = 'error';
      job.error = 'فشلت معالجة الفيديو. تأكد من سلامة الملف أو جرّب وضع libx264.';
      console.error('FFmpeg stderr:', stderrBuf.slice(-500));
      notify({ status: 'error', error: job.error });
    }
  });
});

// بث التقدم الحي (SSE)
app.get('/api/progress/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).end();

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(
    `data: ${JSON.stringify({
      status: job.status,
      progress: job.progress,
      error: job.error,
      downloadUrl: job.status === 'done' ? `/api/download/${job.id}` : null,
    })}\n\n`
  );

  job.clients.push(res);
  req.on('close', () => {
    job.clients = job.clients.filter((c) => c !== res);
  });
});

// إلغاء المعالجة
app.post('/api/cancel/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (job) {
    job.status = 'cancelled';
    if (job.proc) job.proc.kill('SIGKILL');
    safeUnlink(job.inputPath);
    safeUnlink(job.outputPath);
    jobs.delete(job.id);
  }
  res.json({ ok: true });
});

// تحميل الفيديو وحذفه بعد الإرسال
app.get('/api/download/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !fs.existsSync(job.outputPath)) {
    return res.status(404).send('الملف غير موجود أو انتهت صلاحيته.');
  }
  res.download(job.outputPath, 'tiktok-smooth-60fps.mp4', (err) => {
    if (!err) {
      setTimeout(() => {
        safeUnlink(job.outputPath);
        jobs.delete(job.id);
      }, 30 * 1000);
    }
  });
});

// معالجة أخطاء Multer (مثل تجاوز الحجم)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'حجم الفيديو يتجاوز الحد الأقصى المسموح (1 جيجابايت).' });
  }
  res.status(400).json({ error: err.message || 'حدث خطأ أثناء الرفع.' });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
