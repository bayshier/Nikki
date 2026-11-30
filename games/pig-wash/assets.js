// ============================================================================
// assets.js —— 真实模型资产装载：内嵌 base64 GLB → three 场景图
// 猪：Poly Pizza「Pig」by Poly by Google (CC-BY 3.0)，1552 verts / 756 tris + 512² JPEG 贴图
// 水枪：Poly Pizza「Watergun」by Linus Ekenstam (CC-BY 3.0)，2018 tris
// 约定：把猪归一成「轴向 X、+X 头、脚踩 y≈-1.05、身长≈2.36」的游戏坐标系
// ============================================================================
(function () {
  'use strict';

  function loadGLB(glbsd, onLoad, onError) {
    var loader = new THREE.GLTFLoader();
    loader.parse(glbsd.toArrayBuffer(), '', function (gltf) { onLoad(gltf.scene); }, function (err) { if (onError) onError(err); });
  }

  // 把场景图缩放/平移到目标包围盒（中心 xz 对 0、底对 yBottom、最长边对 targetLen）
  // 注意：先 updateMatrixWorld 再算包围盒，且 fit 作用于 pivot 自身属性
  function fitBBox(root, yBottom, targetLen) {
    root.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(root);
    var size = box.getSize(new THREE.Vector3());
    var scale = targetLen / Math.max(size.x, size.y, size.z);
    var center = box.getCenter(new THREE.Vector3());
    // 包一层 fit 组，不污染 root 的用户变换
    var fit = new THREE.Group();
    fit.scale.setScalar(scale);
    fit.position.set(-center.x * scale, yBottom - box.min.y * scale, -center.z * scale);
    var wrapper = new THREE.Group();
    wrapper.add(fit);
    fit.add(root);
    return wrapper;
  }

  window.PWAssets = {
    // 真实扫描猪：轴向 Z（+Z 尾 / -Z 头 或反之由扫描决定），这里统一转成 +X 头
    loadPig: function (onReady, onError) {
      if (!window.PW_PIG_GLB) { if (onError) onError(new Error('asset-pig.js missing')); return; }
      loadGLB(window.PW_PIG_GLB, function (scene) {
        // 扫描件：身长沿 Z（±3.78），Y up，高 4.1。转到 +X 头：绕 Y 轴 +90°（Z→X）
        var pivot = new THREE.Group();
        pivot.add(scene);
        scene.rotation.y = Math.PI / 2;   // 扫描件头朝 -Z：+90° 转成 +X 头
        var fitted = fitBBox(pivot, -1.05, 2.6);
        onReady(fitted);
      }, onError);
    },
    // 真实水枪：枪管沿 +X（喷嘴在 +X 端：绿色细口 r≈0.008 @ X≈0.27）、握把朝 -Y
    // → 绕 Z 转 +90°：(x,y,z)→(-y,x,z)，枪口 +X → +Y 顶
    loadGun: function (onReady, onError) {
      if (!window.PW_GUN_GLB) { if (onError) onError(new Error('asset-gun.js missing')); return; }
      loadGLB(window.PW_GUN_GLB, function (scene) {
        var pivot = new THREE.Group();
        pivot.add(scene);
        scene.rotation.z = Math.PI / 2;
        pivot.updateMatrixWorld(true);
        var box = new THREE.Box3().setFromObject(pivot);
        var size = box.getSize(new THREE.Vector3());
        var scale = 0.78 / Math.max(size.x, size.y, size.z);
        pivot.scale.setScalar(scale);
        pivot.updateMatrixWorld(true);
        box.setFromObject(pivot);
        var c = box.getCenter(new THREE.Vector3());
        // 握在手里：盒底沉到原点下方（握把在锚点附近，枪身向上探出）
        pivot.position.set(-c.x, -box.min.y - 0.18, -c.z);
        pivot.updateMatrixWorld(true);
        // 实测枪口：变换后 Y 最高的顶点簇质心（顶端圆口），供水流起点对齐
        var best = -1e9, mx = 0, my = 0, mz = 0, cnt = 0;
        var v = new THREE.Vector3();
        scene.traverse(function (n) {
          if (!n.isMesh || !n.geometry.attributes.position) return;
          var pa = n.geometry.attributes.position;
          for (var i = 0; i < pa.count; i++) {
            v.fromBufferAttribute(pa, i);
            n.localToWorld(v);   // 不在场景中 → 结果即 wrapper 局部坐标
            if (v.y > best) { best = v.y; mx = my = mz = 0; cnt = 0; }
            if (v.y > best - 0.02) { mx += v.x; my += v.y; mz += v.z; cnt++; }
          }
        });
        var wrapper = new THREE.Group();
        wrapper.add(pivot);
        if (cnt > 0) wrapper.userData.muzzle = new THREE.Vector3(mx / cnt, my / cnt, mz / cnt);
        onReady(wrapper);
      }, onError);
    }
  };
})();
