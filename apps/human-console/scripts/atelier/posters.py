"""Lossless first decoded frames for reduced motion. No video playback required."""
import subprocess
from pathlib import Path

def poster(movie):
    subprocess.run(['ffmpeg','-v','error','-y','-threads','2','-i',movie,'-frames:v','1',
                    '-pix_fmt','bgra','-c:v','libwebp','-lossless','1','-compression_level','2',
                    movie.with_suffix('.webp')],check=True)

if __name__ == '__main__':
    for movie in (Path(__file__).resolve().parents[2]/'src/renderer/assets/wardrobe').glob('*/*.mp4'):
        if movie.stem not in ('idle_stretch','idle_coffee','idle_breathe'):
            poster(movie)
