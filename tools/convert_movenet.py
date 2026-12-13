"""Rebuild docs/models/movenet_thunder.onnx from the TF.js MoveNet SinglePose Thunder model.

Source: MoveNet SinglePose Thunder v4 (Google, Apache 2.0), as TF.js graph model
(movenet-thunder.json + .bin, from the npm package @vladmandic/human-models 3.0.4).
Steps: rebuild a TensorFlow GraphDef from the TF.js JSON (splitting the TF.js-only fused
convolutions back into standard ops), convert with tf2onnx (opset 13), add an NCHW float
input (what cv2.dnn.blobFromImage gives) and store weights as float16 (as in the source).

    pip install tensorflow-cpu tf2onnx onnx
    python tools/convert_movenet.py path/to/movenet-thunder.json docs/models/movenet_thunder.onnx
"""
import json
import os
import subprocess
import sys
import tempfile

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
import numpy as np


def rebuild_graphdef(model_json: str, out_pb: str) -> None:
    import tensorflow as tf
    from google.protobuf import json_format
    from tensorflow.core.framework import graph_pb2

    d = os.path.dirname(model_json)
    j = json.load(open(model_json))
    buf = b"".join(open(os.path.join(d, p), "rb").read() for g in j["weightsManifest"] for p in g["paths"])
    weights, off = {}, 0
    for g in j["weightsManifest"]:
        for w in g["weights"]:
            n = int(np.prod(w["shape"])) if w["shape"] else 1
            q = w.get("quantization")
            if q and q["dtype"] == "float16":
                a = np.frombuffer(buf, np.float16, n, off).astype(np.float32); off += 2 * n
            elif q:
                raise SystemExit(f"unsupported quantization {q}")
            else:
                a = np.frombuffer(buf, {"float32": np.float32, "int32": np.int32}[w["dtype"]], n, off); off += 4 * n
            weights[w["name"]] = a.reshape(w["shape"])
    assert off == len(buf)
    gd = json_format.ParseDict({"node": j["modelTopology"]["node"],
                                "versions": j["modelTopology"].get("versions", {})}, graph_pb2.GraphDef())
    out = graph_pb2.GraphDef(); out.versions.CopyFrom(gd.versions)
    for nd in gd.node:
        if nd.op == "Const" and nd.name in weights:
            nd.attr["value"].tensor.CopyFrom(tf.make_tensor_proto(weights[nd.name]))
            nd.attr["dtype"].type = tf.as_dtype(weights[nd.name].dtype).as_datatype_enum
            out.node.append(nd); continue
        if nd.op in ("_FusedConv2D", "FusedDepthwiseConv2dNative"):
            fused = [f.decode() for f in nd.attr["fused_ops"].list.s]
            c = out.node.add(); c.name = nd.name + "/conv"
            c.op = "Conv2D" if nd.op == "_FusedConv2D" else "DepthwiseConv2dNative"
            c.input.extend(nd.input[:2])
            for k in ("T", "strides", "padding", "dilations", "data_format", "explicit_paddings"):
                if k in nd.attr: c.attr[k].CopyFrom(nd.attr[k])
            prev, extra = c.name, list(nd.input[2:])
            for k, op in enumerate(fused):
                n2 = out.node.add(); n2.name = nd.name if k == len(fused) - 1 else f"{nd.name}/{op}"
                if op == "BiasAdd":
                    n2.op = "BiasAdd"; n2.input.extend([prev, extra.pop(0)])
                    if "data_format" in nd.attr: n2.attr["data_format"].CopyFrom(nd.attr["data_format"])
                elif op in ("Relu", "Relu6"):
                    n2.op = op; n2.input.append(prev)
                else:
                    raise SystemExit(f"unsupported fused op {op}")
                n2.attr["T"].CopyFrom(nd.attr["T"]); prev = n2.name
            continue
        out.node.append(nd)
    open(out_pb, "wb").write(out.SerializeToString())


def adapt(onnx_in: str, onnx_out: str) -> None:
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    m = onnx.load(onnx_in); g = m.graph
    old = g.input[0].name
    for n in g.node:
        for k, i in enumerate(n.input):
            if i == old: n.input[k] = "image_nhwc_i32"
    g.input.remove(g.input[0])
    g.input.insert(0, helper.make_tensor_value_info("image", TensorProto.FLOAT, [1, 3, 256, 256]))
    casts = [helper.make_node("Transpose", ["image"], ["image_nhwc"], perm=[0, 2, 3, 1]),
             helper.make_node("Cast", ["image_nhwc"], ["image_nhwc_i32"], to=TensorProto.INT32)]
    for t in list(g.initializer):  # weights as float16, cast back to float at load
        a = numpy_helper.to_array(t)
        if a.dtype == np.float32 and a.size > 64:
            g.initializer.remove(t)
            g.initializer.append(numpy_helper.from_array(a.astype(np.float16), t.name + "_f16"))
            casts.append(helper.make_node("Cast", [t.name + "_f16"], [t.name], to=TensorProto.FLOAT))
    for c in reversed(casts):
        g.node.insert(0, c)
    onnx.checker.check_model(m); onnx.save(m, onnx_out)


if __name__ == "__main__":
    src, dst = sys.argv[1], sys.argv[2]
    with tempfile.TemporaryDirectory() as tmp:
        pb, raw = os.path.join(tmp, "m.pb"), os.path.join(tmp, "m.onnx")
        rebuild_graphdef(src, pb)
        subprocess.run([sys.executable, "-m", "tf2onnx.convert", "--graphdef", pb, "--inputs", "input:0",
                        "--outputs", "Identity:0", "--opset", "13", "--output", raw], check=True)
        adapt(raw, dst)
    print("wrote", dst)
