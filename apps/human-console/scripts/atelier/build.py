"""Build all outfits, or the named subset. Scratch frames stay out of the app."""
import json, os, sys, subprocess, tempfile
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

here = Path(__file__).resolve().parent
model = here.parents[3] / 'design/cat-atelier/model-b'
sys.path.insert(0, str(model/'phase2'))
import pack_planes as pack
from stage import bake
from posters import poster
from portraits import encode_atlas

config = json.loads((here/'web.json').read_text())
pack.SIZE, pack.FPS = config['size'], config['fps']
target = here.parents[1]/'src/renderer/assets/wardrobe'
wide_portraits = json.loads((here.parents[1]/'src/renderer/components/wardrobe/framing.json').read_text())['widePortraits']

def build(key):
    scene = model/'phase3/astra-outfits'/config['outfits'][key]
    dest = target/key
    dest.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(prefix=key+'-') as folder:
        tmp = Path(folder).resolve()
        for pose, clips in pack.REELS.items():
            print(key,pose,flush=True)
            subprocess.run(['blender','-b','--factory-startup',scene/(pose+'.blend'),'-t','3',
                '--python-exit-code','1','-P',here/'shoot.py','--',*(['--wide-portrait'] if key in wide_portraits else []),tmp],check=True)
            for clip,n in clips:
                pack.encode(tmp,tmp,clip,range(len(pack.resample_indices(n,36,pack.FPS))))
                os.replace(tmp/(clip+'.mp4'),dest/(clip+'.mp4'))
                if pose == 'Desk':
                    poster(dest/(clip+'.mp4'))
            if pose == 'Stand':
                encode_atlas(tmp,dest)
        with tempfile.TemporaryDirectory(prefix=key+"-stage-") as stills:
            bake(key,Path(stills).resolve())
    print('DONE',key,flush=True)

if __name__ == '__main__':
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(build,sys.argv[1:] or config['outfits']))
