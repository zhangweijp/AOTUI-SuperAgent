"""Bake the high-resolution selection frame and the matching wardrobe thumbnail."""
from pathlib import Path
import json, os, subprocess, sys, tempfile
from portraits import encode_atlas

here = Path(__file__).resolve().parent
model = here.parents[3]/'design/cat-atelier/model-b'
target = here.parents[1]/'src/renderer/assets/wardrobe'
outfits = json.loads((here/'web.json').read_text())['outfits']

def bake(key, tmp):
    src = model/'phase3/astra-outfits'/outfits[key]/'Stand.blend'
    subprocess.run(['blender','-b','--factory-startup',src,'-t','3','--python-exit-code','1',
                    '-P',here/'shoot.py','--','--demo-still',tmp],check=True)
    encode_atlas(tmp,tmp)
    subprocess.run(['ffmpeg','-v','error','-i',tmp/'portrait.png','-c:v','libwebp',
                    '-lossless','1','-compression_level','2',tmp/'stage.webp'],check=True)
    subprocess.run(['ffmpeg','-v','error','-i',tmp/'portrait/0000.png','-vf',
                    'crop=754:1080,scale=168:240:flags=lanczos',tmp/'look.png'], check=True)
    (target/key).mkdir(parents=True,exist_ok=True)
    for f in ['stage.webp','look.png']:
        os.replace(tmp/f,target/key/f)

if __name__ == '__main__':
    for key in sys.argv[1:] or outfits:
        with tempfile.TemporaryDirectory() as d:
            bake(key, Path(d).resolve())
        print('DONE',key,flush=True)
