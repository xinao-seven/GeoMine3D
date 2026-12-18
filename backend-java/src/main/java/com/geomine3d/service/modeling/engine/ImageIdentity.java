package com.geomine3d.service.modeling.engine;

/** 引擎镜像身份：镜像名 + 本地镜像 ID + repo digest 列表。 */
public record ImageIdentity(
        String image,
        String imageId,
        java.util.List<String> repoDigests
) {

    public ImageIdentity {
        repoDigests = repoDigests == null ? java.util.List.of() : java.util.List.copyOf(repoDigests);
    }

    public static ImageIdentity unavailable(String image) {
        return new ImageIdentity(image, null, java.util.List.of());
    }
}
