"""Bake both motion sizes from the same Blender samples, or just HD."""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from posters import poster

here = Path(__file__).resolve().parent
model = here.parents[3] / 'design/cat-atelier/model-b'
sys.path.insert(0, str(model / 'phase2'))
import pack_planes as pack

config = json.loads((here / 'web.json').read_text())
assets = here.parents[1] / 'src/renderer/assets'


def targets(key, both):
    yield assets / 'wardrobe-hd' / key, config['stageMotionSize']
    if both:
        yield assets / 'wardrobe' / key, config['size']


def bake(job):
    key, pose, both = job
    scene = model / 'phase3/astra-outfits' / config['outfits'][key] / (pose + '.blend')
    with tempfile.TemporaryDirectory(prefix=key+'-hd-') as folder:
        tmp = Path(folder).resolve()
        print('START', key, pose, flush=True)
        subprocess.run(['blender','-b','--factory-startup',scene,'-t','4',
            '--python-exit-code','1','-P',here/'shoot.py','--','--stage-motion',tmp],check=True)
        # The plane encoder takes its size from module globals. Keep each job
        # in its own process and resample the original planes, never the MP4.
        for dest, size in targets(key, both):
            dest.mkdir(exist_ok=True, parents=True)
            pack.SIZE, pack.FPS = size, config['fps']
            for clip, n in pack.REELS[pose]:
                count = len(pack.resample_indices(n, 36, pack.FPS))
                pack.encode(tmp, tmp, clip, range(count))
                movie = tmp / (clip+'.mp4')
                if pose == 'Desk':
                    poster(movie)
                    os.replace(movie.with_suffix('.webp'), dest / (clip+'.webp'))
                os.replace(movie, dest/movie.name)
                print('READY', key, size, clip, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--both', action='store_true', help='also export compact videos and desk posters')
    parser.add_argument('--resume', action='store_true', help='skip scenes with all outputs present')
    parser.add_argument('keys', nargs='*')
    args = parser.parse_args()
    jobs = []
    for key in args.keys or config['outfits']:
        if key not in config['outfits']:
            parser.error('Unknown outfit: ' + key)
        for pose, clips in pack.REELS.items():
            extensions = ['.mp4', '.webp'] if pose == 'Desk' else ['.mp4']
            if args.resume and all((dest / (clip + ext)).is_file()
                                   for dest, _ in targets(key, args.both)
                                   for clip, _ in clips for ext in extensions):
                continue
            jobs.append((key, pose, args.both))
    with ProcessPoolExecutor(max_workers=2) as pool:
        list(pool.map(bake, jobs))
