// Загружаем переменные окружения
require('dotenv').config();

const { Telegraf } = require('telegraf');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const { exec } = require('child_process');
const os = require('os');

// === Настройки из .env ===
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const MASTER_ID = process.env.MASTER_ID;
if (!TOKEN) {
	console.error('❌ Ошибка: TELEGRAM_BOT_TOKEN не задан в .env');
	process.exit(1);
}

let volumePercent = parseInt(process.env.DEFAULT_VOLUME, 10) || 50;
volumePercent = Math.max(0, Math.min(100, volumePercent));

let audioQueue;

// Определяем команду воспроизведения в зависимости от ОС
function getPlayCommand(wavPath) {
	const platform = process.platform;
	if (platform === 'darwin') {
		// macOS
		return `afplay "${wavPath}"`;
	} else if (platform === 'win32') {
		// Windows — используем ffplay (должен быть в PATH)
		return `ffplay -nodisp -autoexit -loglevel quiet "${wavPath}"`;
	} else {
		// Linux и другие Unix-подобные
		// Попробуем ffplay (универсально), fallback на aplay
		return `ffplay -nodisp -autoexit -loglevel quiet "${wavPath}"`;
		// Альтернатива: `aplay -q "${wavPath}"`
	}
}

const checkAccess = (ctx) => Number(ctx?.update?.message?.from?.id) === Number(MASTER_ID);

async function main() {
	const Queue = (await import('queue')).default;
	audioQueue = new Queue({ autostart: true, concurrency: 1 });

	const bot = new Telegraf(TOKEN);

	bot.start((ctx) => {
		if (!checkAccess(ctx)) {
			return;
		}

		ctx.reply(
			'Привет! Отправь мне голосовое сообщение — я воспроизведу его на сервере.\n' +
			'Используй /volume N чтобы изменить громкость (0–100).'
		);
	});

	bot.command('volume', (ctx) => {
		if (!checkAccess(ctx)) {
			return;
		}

		const args = ctx.message.text.split(/\s+/).slice(1);
		const vol = parseInt(args[0], 10);

		if (isNaN(vol) || vol < 0 || vol > 100) {
			return ctx.reply('Использование: /volume <число от 0 до 100>');
		}

		volumePercent = vol;
		ctx.reply(`Громкость установлена на ${volumePercent}%`);
	});

	bot.on('voice', async (ctx) => {
		if (!checkAccess(ctx)) {
			return;
		}

		try {
			const fileId = ctx.message.voice.file_id;
			const fileLink = await ctx.telegram.getFileLink(fileId);
			const oggPath = path.join(os.tmpdir(), `${fileId}.ogg`);
			const wavPath = path.join(os.tmpdir(), `${fileId}.wav`);

			const response = await fetch(fileLink);
			if (!response.ok) throw new Error('Не удалось скачать файл');
			const arrayBuffer = await response.arrayBuffer();
			fs.writeFileSync(oggPath, Buffer.from(arrayBuffer));

			await convertOggToWav(oggPath, wavPath, volumePercent);

			audioQueue.push((cb) => {
				playWav(wavPath)
					.then(() => {
						try { fs.unlinkSync(oggPath); } catch { }
						try { fs.unlinkSync(wavPath); } catch { }
						cb();
					})
					.catch((err) => {
						console.error('Ошибка воспроизведения:', err);
						try { fs.unlinkSync(oggPath); } catch { }
						try { fs.unlinkSync(wavPath); } catch { }
						cb(err);
					});
			});

			await ctx.reply('✅ Голосовое сообщение поставлено в очередь.');
		} catch (err) {
			console.error('Ошибка обработки голосового:', err);
			await ctx.reply('❌ Не удалось обработать голосовое сообщение.');
		}
	});

	await bot.launch();
	console.log('✅ Бот запущен!');
	console.log(`🔊 Громкость по умолчанию: ${volumePercent}%`);
	console.log(`🖥️  Платформа: ${process.platform}`);

	process.once('SIGINT', () => bot.stop('SIGINT'));
	process.once('SIGTERM', () => bot.stop('SIGTERM'));
}

// Конвертация с громкостью (всё делает ffmpeg)
function convertOggToWav(inputOgg, outputWav, volumePercent) {
	return new Promise((resolve, reject) => {
		const volFactor = volumePercent / 100;
		ffmpeg(inputOgg)
			.audioCodec('pcm_s16le')
			.audioChannels(1)
			.audioFrequency(44100)
			.outputOptions(['-f', 'wav', '-af', `volume=${volFactor}`])
			.on('end', resolve)
			.on('error', reject)
			.save(outputWav);
	});
}

// Воспроизведение через системную утилиту
function playWav(wavPath) {
	return new Promise((resolve, reject) => {
		const cmd = getPlayCommand(wavPath);
		console.log(`▶️ Выполняется: ${cmd}`);
		exec(cmd, (error, stdout, stderr) => {
			if (error) {
				reject(error);
			} else {
				resolve();
			}
		});
	});
}

main().catch(console.error);