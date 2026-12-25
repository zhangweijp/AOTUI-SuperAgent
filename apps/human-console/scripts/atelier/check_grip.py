"""Run via blender --background --factory-startup --python-exit-code 1 -P .../check_grip.py.
Optional: -- tang ming. Check the actual 12 fps samples plus the closing frame.
"""
from pathlib import Path
import json
import sys
import bpy
from mathutils.bvhtree import BVHTree

here = Path(__file__).resolve().parent
model = here.parents[3] / 'design/cat-atelier/model-b'
sys.path[:0] = [str(here), str(model/'phase2')]
from hands import apply, U
from encode_actor import resample_indices

config = json.loads((here/'web.json').read_text())
outfits = config['outfits']
names = ['Palm','Thumb'] + ['Finger ' + str(i+1) for i in range(4)]


def check(key):
    path = model/'phase3/astra-outfits'/outfits[key]/'Stand.blend'
    bpy.ops.wm.open_mainfile(filepath=str(path))
    scene = bpy.context.scene
    apply(scene)
    start, count = scene['idle_coffee']
    frames = resample_indices(count,36,config['fps']) + [count]
    graph = bpy.context.evaluated_depsgraph_get()
    cup = scene.objects['Ivory stoneware'].parent

    def mesh(name):
        obj = scene.objects[name].evaluated_get(graph)
        local = cup.matrix_world.inverted() @ obj.matrix_world
        points = [local @ v.co / U for v in obj.data.vertices]
        return points, BVHTree.FromPolygons(points, [p.vertices[:] for p in obj.data.polygons])

    # Test the surfaces, not the intentionally offset ink shells. Check the
    # opposing thumb/index pads as well as the supporting palm, so a detached
    # grip cannot pass just by being clear of the cup.
    gaps = {'Thumb': 0, 'Finger 1': 0, 'Palm.001': 0}
    for i in frames:
        scene.frame_set(start+i)
        _, handle = mesh('Porcelain handle')
        _, body = mesh('Ivory stoneware')
        for suffix in ('', '.001'):
            for part in names:
                name = part + suffix
                points, tree = mesh(name)
                for target, ref in [('handle',handle), ('body',body)]:
                    if ref.overlap(tree):
                        raise ValueError((key,start+i,name,target,'intersect'))
                if name in ('Thumb','Finger 1') or (name == 'Palm.001' and .30 <= i/count <= .70):
                    ref = body if suffix else handle
                    gaps[name] = max(gaps[name], min(ref.find_nearest(p)[3] for p in points))
    print('GRIP',key,len(frames),{k:round(v,3) for k,v in gaps.items()},flush=True)
    if max(gaps.values()) > 1:
        raise ValueError((key, 'missing contact', gaps))


for outfit in (sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else outfits):
    check(outfit)
