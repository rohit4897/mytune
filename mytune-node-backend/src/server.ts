import express from 'express';
import cors from 'cors';
import { Innertube, UniversalCache } from 'youtubei.js';

const app = express();
app.use(cors());

let yt: Innertube;

async function initYouTube() {
  yt = await Innertube.create({ cache: new UniversalCache(false) });
  console.log('YouTubei.js client initialized.');
}

app.get('/api/stream/:videoId', async (req, res) => {
  const { videoId } = req.params;
  try {
    if (!yt) await initYouTube();

    const info = await yt.music.getInfo(videoId);
    const format = info.chooseFormat({ type: 'audio', quality: 'best' });

    if (format) {
       // Using decipher to get the usable URL if possible
       const url = await format.decipher(yt.session.player);
       res.json({ url });
    } else {
       res.status(404).json({ error: 'Audio stream not found' });
    }

  } catch (error: any) {
    console.error('Error fetching stream:', error.message);
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, async () => {
  await initYouTube();
  console.log(`Server running on port ${PORT}`);
});
