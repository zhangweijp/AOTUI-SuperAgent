"""Read one editable scene in Blender. No source scene is saved."""
import json, sys
from pathlib import Path
import bpy
from math import radians
from mathutils import Vector

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parents[3] / 'design/cat-atelier/model-b/phase2'))
from shoot_actor import setup_aov_compositor, set_fo_dir, REELS, U
from encode_actor import resample_indices
from fur_system import install_aov_outputs
from framing import frame_desk, DESK

root = Path(sys.argv[-1])
config = json.loads((here/'web.json').read_text())
scene = bpy.context.scene
sys.path.insert(0, str(here))
from hands import apply as fit_hands
fit_hands(scene)
render = scene.render
render.resolution_percentage = 100
render.resolution_x = render.resolution_y = config['size']
render.image_settings.file_format = 'PNG'
render.image_settings.color_mode = 'RGBA'
render.image_settings.compression = 8
render.film_transparent = True
render.use_persistent_data = True
render.compositor_device = 'CPU'
scene.cycles.samples = 6
scene.cycles.max_bounces = 0
scene.cycles.use_denoising = False
scene.cycles.device = 'CPU'
# All surfaces are cel-shaded emission. No indirect lighting or light tree needed.
for mat in bpy.data.materials:
    mat.cycles.emission_sampling = 'NONE'
install_aov_outputs(scene, None)

def restore_iris(color, region):
    # Older scenes predate the AOV. Tap the original animated iris, pupil and glint factors.
    nt = bpy.data.materials['Acting iris • '+color].node_tree
    if any(n.type == 'OUTPUT_AOV' and n.aov_name == 'atelier_mask' for n in nt.nodes):
        return
    iris = nt.nodes['Iris • '+color]
    layers = [n for n in nt.nodes if n.type == 'MIX_RGB']
    def factor(n):
        return n.inputs[0].links[0].from_socket
    layer = next(n for n in layers if n.inputs[2].is_linked and n.inputs[2].links[0].from_node == iris)
    coverage = factor(layer)
    for _ in range(2):
        layer = next(n for n in layers if n.inputs[1].links[0].from_node == layer)
        inv = nt.nodes.new('ShaderNodeMath')
        inv.operation = 'SUBTRACT'
        inv.inputs[0].default_value = 1
        nt.links.new(factor(layer), inv.inputs[1])
        mul = nt.nodes.new('ShaderNodeMath')
        mul.operation = 'MULTIPLY'
        nt.links.new(coverage, mul.inputs[0])
        nt.links.new(inv.outputs[0], mul.inputs[1])
        coverage = mul.outputs[0]
    comb = nt.nodes.new('ShaderNodeCombineColor')
    comb.inputs[0].default_value = region
    nt.links.new(factor(iris), comb.inputs[1])
    nt.links.new(coverage, comb.inputs[2])
    out = nt.nodes.new('ShaderNodeOutputAOV')
    out.aov_name = 'atelier_mask'
    nt.links.new(comb.outputs[0], out.inputs[0])

restore_iris('blue', .8)
restore_iris('gold', .9)
outputs = setup_aov_compositor(scene, root)

def shoot(clip, i, frame):
    scene.frame_set(frame)
    stem = f'{i:04d}'
    folder = root/clip
    folder.mkdir(parents=True, exist_ok=True)
    for node, group in zip(outputs, ['aov_mask','aov_uv','face']):
        set_fo_dir(node, root/group/clip, stem)
    render.filepath = str(folder/(stem+'.png'))
    bpy.ops.render.render(write_still=True)

# Keep the stock lens axis and project the same ground plane for every costume.
# Expand upward for crowns without tilting the camera or changing perspective.
framing = json.loads((here.parents[1]/'src/renderer/components/wardrobe/framing.json').read_text())
pose = scene.name.lower()
frame = framing[pose]
span = frame['span']
extra = frame['headroom']
cam = scene.camera
cam.data.shift_x = 0
cam.data.shift_y = extra / (2 * (span + extra))
if pose == 'stand':
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = (span + extra) * U
    cam.rotation_euler = (radians(87), 0, radians(-6))
    cam.location = Vector((-20, 0, 462)) * U + cam.rotation_euler.to_matrix() @ Vector((0, 0, 4))
else:
    assert pose == 'desk' and span == DESK[2]
    frame_desk(cam)
    cam.data.lens *= span / (span + extra)

if '--demo-still' in sys.argv:
    assert scene.name == 'Stand'
    render.resolution_x = render.resolution_y = 1080
    scene.cycles.samples = 12
    shoot('portrait', 0, 1)
else:
    if '--stage-motion' in sys.argv:
        render.resolution_x = render.resolution_y = config['stageMotionSize']
    elif scene.name == 'Stand':
        # Use an independent camera to retain resolution at small avatar sizes.
        original = scene.camera
        cam = bpy.data.objects.new('Portrait', bpy.data.cameras.new('Portrait'))
        scene.collection.objects.link(cam)
        cam.location = Vector((0,-2600,844))*U
        cam.rotation_euler = Vector((0,1,0)).to_track_quat('-Z','Y').to_euler()
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = (275 if '--wide-portrait' in sys.argv else 211)*U
        scene.camera = cam
        render.resolution_x = render.resolution_y = config['portraitSize']
        shoot('portrait',0,1)
        scene.camera = original
        render.resolution_x = render.resolution_y = config['size']
    for clip, length in REELS[scene.name]:
        start, count = scene[clip]
        assert count == length
        for i, offset in enumerate(resample_indices(count,36,config['fps'])):
            shoot(clip,i,start+offset)
