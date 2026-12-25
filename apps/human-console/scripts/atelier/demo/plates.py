"""Use the same lossless first frames in the offline comparison as in the app."""
from pathlib import Path
import base64, json, sys

here = Path(__file__).resolve().parent.parent
dest = here.parents[3]/'design/cat-atelier/next-superagent/plates'
dest.mkdir(parents=True, exist_ok=True)
outfits = json.loads((here/'web.json').read_text())['outfits']
for key in sys.argv[1:] or outfits:
    if key not in outfits:
        raise ValueError(key)
    image = here.parents[1]/'src/renderer/assets/wardrobe'/key/'stage.webp'
    b64 = base64.b64encode(image.read_bytes()).decode()
    (dest/(key+'.js')).write_text(f'window.placeCat("{key}","data:image/webp;base64,{b64}");\n')
