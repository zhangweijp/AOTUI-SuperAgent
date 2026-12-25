import subprocess

def encode_atlas(tmp, dest):
    args = ['ffmpeg','-v','error','-y','-filter_complex_threads','2']
    for plane in ['.', 'aov_mask', 'aov_uv', 'face']:
        args += ['-i',tmp/plane/'portrait/0000.png']
    graph = (
        '[0:v]format=rgba,premultiply=inplace=1,format=rgba,split[base][matte];'
        '[base]format=rgb24[beauty];[matte]alphaextract,format=rgb24[alpha];'
        '[1:v]format=rgb24,extractplanes=r+g+b[id][light][cov];'
        '[2:v]format=rgb24,extractplanes=r+g+b[x][z][y];'
        '[beauty][alpha][id]hstack=3[top];[light][cov][x]hstack=3,format=rgb24[mid];'
        '[3:v]format=gray[ink];[z][y][ink]hstack=3,format=rgb24[low];'
        '[top][mid][low]vstack=3,format=rgb24[atlas]'
    )
    subprocess.run(args+['-filter_complex',graph,'-map','[atlas]','-frames:v','1',dest/'portrait.png'],check=True)
