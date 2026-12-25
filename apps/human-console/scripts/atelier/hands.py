"""Model B shared corrective shapes, in artist units. The scene files stay editable."""
from math import cos, sin, tau
import bpy
from mathutils import Vector as V, Matrix

U = 1.7 / 913
X, Y, Z = (V(axis) for axis in ((1,0,0),(0,1,0),(0,0,1)))


def ring(p, a, b, n):
    return [p + a*cos(tau*j/n) + b*sin(tau*j/n) for j in range(n)]


def sweep(path, rows, n=24):
    """Parallel transport a round section through a gently curved centre line."""
    controls = [V(point) for point in path]
    knots = []
    for i in range(rows):
        t = (len(path)-1) * i / (rows-1)
        j = min(int(t), len(path)-2)
        a,b,c,d = [controls[min(len(path)-1,max(0,k))] for k in range(j-1,j+3)]
        u = t-j
        knots.append(b + .5*u*(c-a + u*(2*a-5*b+4*c-d + u*(3*b-3*c+d-a))))
    vertices = []
    for i,p in enumerate(knots):
        axis = (knots[min(rows-1,i+1)] - knots[max(0,i-1)]).xyz.normalized()
        normal = previous.rotation_difference(axis) @ normal if i else axis.orthogonal().normalized()
        previous = axis
        vertices.extend(ring(p.xyz, normal*p.w, axis.cross(normal)*p.w, n))
    return vertices


def sculpt(ob, vertices):
    assert not ob.data.shape_keys and len(ob.data.vertices) == len(vertices), ob.name
    for v,p in zip(ob.data.vertices, vertices):
        v.co = p*U
    ob.data.update()


def resting(scene, rig, side):
    suffix,tag = ('','.R') if side < 0 else ('.001','.L')
    wrist = rig.data.bones['Hand'+tag].head_local / U
    def part(name, points, ink):
        ob = scene.objects[name + suffix]
        line = scene.objects['Line • ' + ob.name]
        assert line.data == ob.data
        line.modifiers['Ink'].strength = ink * U
        sculpt(ob, [wrist + p for p in points])

    # The first two rings enter the forearm. A tilted web releases the little
    # finger sooner. The loose curl is left to the animated digit bones.
    palm = []
    for z,w,d,tilt in [(8,5,5,0),(2,9,9,0),(-7,11.3,9.6,0),(-16,14,10,.6),
                       (-25,16.3,9.5,1.2),(-31,16,8.6,1.8),(-36,14.7,6,2),(-38,10,3,2)]:
        palm.extend(ring(V((0,0,z)), X*w+Z*tilt*side, -Y*d, 40))
    part('Palm',palm,.92)
    thumb = [(-7,0,-9,4.2),(-11,1,-16,5.9),(-14,2.4,-24,4.9),
             (-15,3.6,-34,4.15),(-14,4,-41,3.3),(-13,4.6,-44,.6)]
    part('Thumb',sweep([(x*side,y,z,r) for x,y,z,r in thumb],31),.66)
    for j,(x,length,radius) in enumerate([(-12,35,4.15),(-3.8,39,4.14),(4,35.5,3.98),(11.5,28,3.62)]):
        name = 'Finger '+str(j+1)
        ob = scene.objects[name+suffix]
        points = []
        for k,(h,r,arc) in enumerate([(-6,.83,0),(-1,1.06,0),(6,.98,-.35),(14,.89,-.5),
                                      (length-10,.85,-.2),(length-6,.78,.24),
                                      (length-3,.69,.64),(length-1,.46,.86),(length,.18,1)]):
            row = ring(V((side*x,arc,-36-h)),X*r*radius,-Y*r*radius*1.05,18)
            # Keep the scored keyboard contact plane, without inheriting the
            # old boxy pads. Blend only the tip height into the desk motion.
            if scene.name == 'Desk':
                for i,v in enumerate(row):
                    old = ob.data.vertices[k*18+i].co/U - wrist
                    blend = [0,0,0,.18,.6,1,1,1,1][k]
                    v.z += (old.z-v.z)*blend
                    v.y += (old.y-v.y)*blend
                    v.x += (old.x-v.x)*blend*min(1, .28*max(0,k-3))
            points.extend(row)
        part(name,points,.54)


def apply(scene):
    if scene.get('atelier_shared_hands'):
        return
    rig = next(o for o in scene.objects if o.type == 'ARMATURE' and 'Hand.R' in o.pose.bones)
    for side in (-1,1):
        resting(scene,rig,side)
    if scene.name == 'Stand':
        cup_grip(scene,rig)
        soften(scene,rig)
    scene['atelier_shared_hands'] = True
    bpy.context.view_layer.update()


def corrective(scene, ob, cup, points, frames):
    """Map a cup-space sculpt back through the existing skin, including ink.

    All vertices of a finger ring carry identical dual-quaternion weights.
    Recover its rigid transformation from two chords and their normal. This
    preserves the armature, topology, rest-space coat attributes and animation.
    """
    start,count = scene['idle_coffee']
    posed = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    matrix = cup.matrix_world.inverted() @ posed.matrix_world
    source = [v.co.copy() for v in ob.data.vertices]
    dest = [matrix @ v.co for v in posed.data.vertices]
    assert len(points) == len(source) == len(dest)
    def basis(row):
        a = (row[0]-row[9]).normalized()
        c = a.cross(row[4]-row[13]).normalized()
        return Matrix((a,c.cross(a),c)).transposed()
    ob.shape_key_add(name='Basis')
    key = ob.shape_key_add(name='Tea • contact',from_mix=False)
    inverse = matrix.inverted()
    for j,point in enumerate(points):
        if ob.name.startswith('Finger') and j % 18 == 0:
            rotation = basis(source[j:]) @ basis(dest[j:]).transposed()
            inverse = rotation.to_4x4()
            inverse.translation = source[j] - rotation @ dest[j]
        key.data[j].co = inverse @ (point*U)
    for offset,value in frames:
        key.value = value
        key.keyframe_insert('value',frame=start+offset)


def cup_grip(scene, rig):
    # The older four robes and the later world scenes have different sleeve
    # lengths. Keep both wrist anchors and fit one C-shaped loop to the palm.
    old = scene.frame_current
    start,count = scene['idle_coffee']
    scene.frame_set(start+count//2)
    cup = scene.objects['Ivory stoneware'].parent
    wrist = cup.matrix_world.inverted() @ rig.matrix_world @ rig.pose.bones['Hand.R'].head / U
    short = wrist.y < 0
    x,y = (-58.,-40.) if short else (-54.,-23.)
    handle = scene.objects['Porcelain handle']
    guide = [(-30,-35,-12,5), (x+7,y,-10,4.5), (x,y,-17,4.35),
             (x,y,-34,4.3), (x,y,-47,4.2), (x+6,y,-55,4.2), (-26,-35,-57,5)]
    if handle.data.shape_keys:
        handle.shape_key_clear()
    sculpt(handle,sweep(guide,len(handle.data.vertices)//24))
    fixed = [(-1,0),(0,1),(count,1),(count+1,0)]
    # The carpus follows the animated cuff. Knuckles settle just outside
    # the handle, with the four pads circling its front and turning inward.
    palm = []
    for t,w,d in [(0,5,5),(.15,9,8),(.34,12,9),(.55,15,9),(.72,16,9),
                  (.87,16.5,8.8),(.96,14,7),(1,10,4)]:
        p = (wrist + Y*7).lerp(V((x-13.1,y-7,-33.5)),t)
        palm.extend(ring(p,Z*w,-X*d,40))
    corrective(scene,scene.objects['Palm'],cup,palm,fixed)
    for i,z in enumerate([-20.8,-29.3,-37.6,-45.2]):
        r = [4.1,4.22,3.98,3.48][i]
        end = [4.2,7.3,6.0,1.8][i]
        path = [(x+dx,y+dy,z+dz,r*k) for dx,dy,dz,k in [
            (-15,2,-.4,.78),(-13,-5,-.25,1),(-8,-8,.2,.99),(-1,-8.55,.4,.96),
            (5,-7.7,.35,.93),(8.1,-4.6,.1,.9),(8.25,.1,-.2,.84),
            (8.1,end-1,-.5,.64),(7.6,end,-.6,.25)]]
        corrective(scene,scene.objects['Finger '+str(i+1)],cup,sweep(path,9,18),fixed)
    # Thumb pad bears on the rear shoulder of the loop, opposing the fingers.
    thumb = [(wrist.x,wrist.y-6,wrist.z+7,4.8),(x-12,y+12,-22,6.35),
             (x-9,y+7,-12,5.2),(x-5,y+3,-4.8,4.6),
             (x+2,y,-.8,4.35),(x+8,y-1,-1.8,3.6),(x+11,y-2,-2.35,.55)]
    corrective(scene,scene.objects['Thumb'],cup,sweep(thumb,31),fixed)
    # Lift the soft pad into contact with the flat foot during the carry.
    body = scene.objects['Ivory stoneware'].evaluated_get(bpy.context.evaluated_depsgraph_get())
    local = cup.matrix_world.inverted() @ body.matrix_world
    bottom = min((local @ v.co).z/U for v in body.data.vertices)
    for name in ('Palm','Finger 1','Finger 2','Finger 3','Finger 4'):
        pad = scene.objects[name+'.001']
        posed = pad.evaluated_get(bpy.context.evaluated_depsgraph_get())
        world = cup.matrix_world.inverted() @ posed.matrix_world
        support = [world @ v.co / U for v in posed.data.vertices]
        for p in support:
            if name == 'Palm':
                p.z += 2.8*max(0,min(1,(47-p.x)/19))
            p.z = min(p.z,bottom-.38)
        corrective(scene,pad,cup,support,[(0,0),(24,1),(97,1),(count,0)])
    scene.frame_set(old)


def soften(scene,rig):
    from mathutils import Quaternion
    from math import radians
    action = rig.animation_data.action
    curves = action.layers[0].strips[0].channelbag(rig.animation_data.action_slot).fcurves
    a, n = scene['idle_breathe']
    b, m = scene['idle_stretch']
    for tag,side in [('.R',-1),('.L',1)]:
        bone = rig.pose.bones['Hand'+tag]
        channels = sorted([c for c in curves if c.data_path == bone.path_from_id('rotation_quaternion')],key=lambda c:c.array_index)
        assert len(channels)==4
        for points in zip(*(c.keyframe_points for c in channels)):
            frame = points[0].co.x
            if a<=frame<=a+n:
                weight = 1
            elif b<=frame<=b+m:
                edge = min(frame-b,b+m-frame)
                weight = max(0,1-edge/28)
                weight = weight*weight*(3-2*weight)
            elif tag == '.L' and frame >= b+m+1:
                first,span = scene['idle_coffee']
                edge = min(frame-first,first+span-frame)
                weight = max(0,1-edge/29)
                weight = weight*weight*(3-2*weight)
            else:
                continue
            turn = Quaternion((0,1,0),radians(-46*side*weight))
            q = Quaternion([p.co.y for p in points]) @ Quaternion((1,0,0),radians(-8*weight)) @ turn
            for point,value in zip(points,q):
                point.co.y = value
        for c in channels:
            c.update()
