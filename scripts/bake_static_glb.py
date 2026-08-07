"""Bake a rigged glTF (.gltf + external .bin buffer) into a static binary .glb.

Why: the JARVIS hologram pipeline (client/js/stage/hologram/gltf-models.js)
rebuilds raw mesh geometry using node matrices and ignores skinning. Per the
glTF spec, a skinned mesh ignores its node transform and is positioned only
by its bones, so loading a rigged model that way renders scattered limbs.
This tool applies the bind-pose skinning on the CPU, producing world-space
static meshes, and writes a single self-contained .glb with skins and
animations stripped. Used to produce client/assets/models/custom/
ironman_action.glb from the "HD Ironman" rig (see LICENSES.txt there).

Usage:
    python scripts/bake_static_glb.py <input.gltf> <output.glb>

The input's buffer uri is resolved relative to the input file. Only a single
external buffer is supported (the common FBX2glTF layout).
"""
import json
import os
import struct
import sys

import numpy as np

NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
NPT = {5120: np.int8, 5121: np.uint8, 5122: np.int16,
       5123: np.uint16, 5125: np.uint32, 5126: np.float32}


def main(in_path, out_path):
    gltf = json.load(open(in_path, encoding="utf-8"))
    buffers = gltf.get("buffers", [])
    if len(buffers) != 1 or "uri" not in buffers[0]:
        raise SystemExit("expected exactly one external buffer with a uri")
    bin_path = os.path.join(os.path.dirname(os.path.abspath(in_path)),
                            buffers[0]["uri"])
    buf = open(bin_path, "rb").read()
    if buffers[0].get("byteLength") not in (None, len(buf)):
        raise SystemExit("buffer byteLength mismatch: %s vs %d"
                         % (buffers[0].get("byteLength"), len(buf)))

    def read_accessor(idx):
        a = gltf["accessors"][idx]
        bv = gltf["bufferViews"][a["bufferView"]]
        ncomp = NCOMP[a["type"]]
        dt = NPT[a["componentType"]]
        isz = np.dtype(dt).itemsize
        count = a["count"]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = bv.get("byteStride") or ncomp * isz
        if stride == ncomp * isz:
            arr = np.frombuffer(buf, dtype=dt, count=count * ncomp, offset=off)
            arr = arr.reshape(count, ncomp)
        else:
            raw = np.frombuffer(buf, dtype=np.uint8, offset=off,
                                count=stride * count).reshape(count, stride)
            arr = raw[:, : ncomp * isz].copy().view(dt).reshape(count, ncomp)
        out = arr.astype(np.float64) if dt == np.float32 else arr
        if a.get("normalized") and dt != np.float32:
            out = out.astype(np.float64) / np.iinfo(dt).max
        return out

    def node_local(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        m = np.eye(4)
        if "scale" in n:
            m = np.diag(list(n["scale"]) + [1.0]) @ m
        if "rotation" in n:
            x, y, z, w = n["rotation"]
            r = np.array([
                [1 - 2 * (y * y + z * z), 2 * (x * y - z * w),
                 2 * (x * z + y * w), 0],
                [2 * (x * y + z * w), 1 - 2 * (x * x + z * z),
                 2 * (y * z - x * w), 0],
                [2 * (x * z - y * w), 2 * (y * z + x * w),
                 1 - 2 * (x * x + y * y), 0],
                [0, 0, 0, 1]], dtype=np.float64)
            m = r @ m
        if "translation" in n:
            t = np.eye(4)
            t[:3, 3] = n["translation"]
            m = t @ m
        return m

    nodes = gltf["nodes"]
    world = [None] * len(nodes)

    def compute_world(i, parent):
        world[i] = parent @ node_local(nodes[i])
        for c in nodes[i].get("children", []):
            compute_world(c, world[i])

    sys.setrecursionlimit(10000)
    for scene in gltf.get("scenes", []):
        for r in scene.get("nodes", []):
            compute_world(r, np.eye(4))
    for i in range(len(nodes)):
        if world[i] is None:
            world[i] = node_local(nodes[i])

    skins = gltf.get("skins", [])
    skin_ibm = {}
    for si, sk in enumerate(skins):
        ibm = read_accessor(sk["inverseBindMatrices"]).reshape(-1, 4, 4)
        skin_ibm[si] = np.transpose(ibm, (0, 2, 1))  # column- to row-major

    baked = []  # (name, material, pos f32 Nx3, nrm f32 Nx3 | None, idx | None)
    for ni, n in enumerate(nodes):
        if "mesh" not in n:
            continue
        mesh = gltf["meshes"][n["mesh"]]
        mname = mesh.get("name") or n.get("name") or "mesh%d" % ni
        for prim in mesh["primitives"]:
            if prim.get("mode", 4) != 4:
                continue  # points/lines are not hologram material
            attrs = prim["attributes"]
            pos = read_accessor(attrs["POSITION"])[:, :3]
            nrm = (read_accessor(attrs["NORMAL"])[:, :3]
                   if "NORMAL" in attrs else None)
            if "skin" in n and "JOINTS_0" in attrs and "WEIGHTS_0" in attrs:
                sk = skins[n["skin"]]
                joints = read_accessor(attrs["JOINTS_0"]).astype(np.int64)
                weights = read_accessor(attrs["WEIGHTS_0"]).astype(np.float64)
                wsum = weights.sum(axis=1, keepdims=True)
                wsum[wsum == 0] = 1.0
                weights = weights / wsum
                jw = np.stack([world[j] for j in sk["joints"]])
                jm = jw @ skin_ibm[n["skin"]]
                vjm = (jm[joints] * weights[..., None, None]).sum(axis=1)
                ph = np.concatenate([pos, np.ones((len(pos), 1))], axis=1)
                pw = np.einsum("nij,nj->ni", vjm, ph)[:, :3]
                nw = (np.einsum("nij,nj->ni", vjm[:, :3, :3], nrm)
                      if nrm is not None else None)
            else:
                m = world[ni]
                ph = np.concatenate([pos, np.ones((len(pos), 1))], axis=1)
                pw = (ph @ m.T)[:, :3]
                nw = (nrm @ np.linalg.inv(m[:3, :3])) if nrm is not None else None
            if nw is not None:
                ln = np.linalg.norm(nw, axis=1, keepdims=True)
                ln[ln == 0] = 1.0
                nw = nw / ln
            idx = None
            if "indices" in prim:
                idx = read_accessor(prim["indices"]).reshape(-1).astype(np.uint32)
            baked.append((mname, prim.get("material"), pw.astype(np.float32),
                          (nw.astype(np.float32) if nw is not None else None),
                          idx))

    if not baked:
        raise SystemExit("no triangle primitives found")

    out_bin = bytearray()

    def push(arr):
        off = len(out_bin)
        out_bin.extend(arr.tobytes())
        while len(out_bin) % 4:
            out_bin.append(0)
        return off, arr.nbytes

    new = {
        "asset": {"generator": "jarvis bake_static_glb (bind pose baked)",
                  "version": "2.0"},
        "scene": 0, "scenes": [{"name": "baked", "nodes": []}],
        "nodes": [], "meshes": [], "materials": gltf.get("materials", []),
        "accessors": [], "bufferViews": [], "buffers": [],
    }
    for name, mat, pw, nw, idx in baked:
        prim = {"attributes": {}, "mode": 4}
        o, nb = push(pw)
        new["bufferViews"].append({"buffer": 0, "byteOffset": o,
                                   "byteLength": nb, "target": 34962})
        new["accessors"].append({
            "bufferView": len(new["bufferViews"]) - 1, "componentType": 5126,
            "count": len(pw), "type": "VEC3",
            "min": [float(x) for x in pw.min(axis=0)],
            "max": [float(x) for x in pw.max(axis=0)]})
        prim["attributes"]["POSITION"] = len(new["accessors"]) - 1
        if nw is not None:
            o, nb = push(nw)
            new["bufferViews"].append({"buffer": 0, "byteOffset": o,
                                       "byteLength": nb, "target": 34962})
            new["accessors"].append({
                "bufferView": len(new["bufferViews"]) - 1,
                "componentType": 5126, "count": len(nw), "type": "VEC3"})
            prim["attributes"]["NORMAL"] = len(new["accessors"]) - 1
        if idx is not None:
            small = idx.max() < 65536 if len(idx) else True
            arr = idx.astype(np.uint16) if small else idx
            o, nb = push(arr)
            new["bufferViews"].append({"buffer": 0, "byteOffset": o,
                                       "byteLength": nb, "target": 34963})
            new["accessors"].append({
                "bufferView": len(new["bufferViews"]) - 1,
                "componentType": 5123 if small else 5125,
                "count": len(arr), "type": "SCALAR"})
            prim["indices"] = len(new["accessors"]) - 1
        if mat is not None:
            prim["material"] = mat
        new["meshes"].append({"name": name, "primitives": [prim]})
        new["nodes"].append({"name": name, "mesh": len(new["meshes"]) - 1})
        new["scenes"][0]["nodes"].append(len(new["nodes"]) - 1)

    new["buffers"] = [{"byteLength": len(out_bin)}]

    json_bytes = json.dumps(new, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    bin_payload = bytes(out_bin) + b"\x00" * ((4 - len(out_bin) % 4) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_payload)
    with open(out_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_payload), 0x004E4942))
        f.write(bin_payload)
    print("wrote %s (%.1f MB, %d primitives)"
          % (out_path, total / 1048576, len(baked)))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
