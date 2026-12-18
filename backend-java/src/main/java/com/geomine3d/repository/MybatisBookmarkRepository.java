package com.geomine3d.repository;


import com.geomine3d.entity.BookmarkDO;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.service.bookmark.CameraState;
import com.geomine3d.service.bookmark.LayerState;
import com.geomine3d.service.bookmark.Point2;
import com.geomine3d.service.bookmark.RetainedSide;
import com.geomine3d.service.bookmark.SectionBookmark;
import com.geomine3d.port.BookmarkRepository;
import com.geomine3d.mapper.BookmarkMapper;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/**
 * 剖面书签仓储实现。相机与图层状态在本层与 JSON 文本互转，
 * domain 只持有类型化的值对象（与审计 detail 的处理方式一致）。
 */
@Repository
public class MybatisBookmarkRepository implements BookmarkRepository {

    private static final TypeReference<List<LayerState>> LAYER_STATES =
            new TypeReference<>() {
            };

    private final BookmarkMapper mapper;
    private final ObjectMapper objectMapper;

    public MybatisBookmarkRepository(BookmarkMapper mapper, ObjectMapper objectMapper) {
        this.mapper = mapper;
        this.objectMapper = objectMapper;
    }

    @Override
    public SectionBookmark insert(SectionBookmark bookmark) {
        BookmarkDO row = toDo(bookmark);
        mapper.insert(row);
        return toDomain(row);
    }

    @Override
    public Optional<SectionBookmark> findByProjectIdAndId(long projectId, long id) {
        return Optional.ofNullable(mapper.selectOne(Wrappers.<BookmarkDO>lambdaQuery()
                        .eq(BookmarkDO::getProjectId, projectId)
                        .eq(BookmarkDO::getId, id)))
                .map(this::toDomain);
    }

    @Override
    public List<SectionBookmark> findPage(long projectId, Long ownerId, int offset, int limit) {
        LambdaQueryWrapper<BookmarkDO> query = baseQuery(projectId, ownerId)
                .orderByDesc(BookmarkDO::getUpdatedAt)
                .orderByDesc(BookmarkDO::getId)
                .last("LIMIT " + limit + " OFFSET " + offset);
        return mapper.selectList(query).stream().map(this::toDomain).toList();
    }

    @Override
    public long count(long projectId, Long ownerId) {
        Long count = mapper.selectCount(baseQuery(projectId, ownerId));
        return count == null ? 0L : count;
    }

    @Override
    public boolean update(SectionBookmark bookmark) {
        return mapper.updateById(toDo(bookmark)) > 0;
    }

    @Override
    public boolean deleteById(long id) {
        return mapper.deleteById(id) > 0;
    }

    private static LambdaQueryWrapper<BookmarkDO> baseQuery(long projectId, Long ownerId) {
        LambdaQueryWrapper<BookmarkDO> query = Wrappers.<BookmarkDO>lambdaQuery()
                .eq(BookmarkDO::getProjectId, projectId);
        if (ownerId != null) {
            query.eq(BookmarkDO::getOwnerId, ownerId);
        }
        return query;
    }

    private SectionBookmark toDomain(BookmarkDO row) {
        CameraState camera = readJson(row.getCameraState(), CameraState.class);
        List<LayerState> layerStates = readJson(row.getLayerState(), LAYER_STATES);
        return new SectionBookmark(
                row.getId(),
                row.getProjectId(),
                row.getModelVersionId(),
                row.getOwnerId(),
                row.getName(),
                new Point2(row.getAxM(), row.getAyM()),
                new Point2(row.getBxM(), row.getByM()),
                row.getCorridorHalfWidthM(),
                RetainedSide.valueOf(row.getRetainedSide()),
                row.getDisplayZScale(),
                camera,
                layerStates == null ? List.of() : layerStates,
                UtcTime.toInstant(row.getCreatedAt()),
                UtcTime.toInstant(row.getUpdatedAt()));
    }

    private BookmarkDO toDo(SectionBookmark bookmark) {
        BookmarkDO row = new BookmarkDO();
        row.setId(bookmark.id() == 0L ? null : bookmark.id());
        row.setProjectId(bookmark.projectId());
        row.setModelVersionId(bookmark.modelVersionId());
        row.setOwnerId(bookmark.ownerId());
        row.setName(bookmark.name());
        row.setAxM(bookmark.a().x());
        row.setAyM(bookmark.a().y());
        row.setBxM(bookmark.b().x());
        row.setByM(bookmark.b().y());
        row.setCorridorHalfWidthM(bookmark.corridorHalfWidthM());
        row.setRetainedSide(bookmark.retainedSide().name());
        row.setDisplayZScale(bookmark.displayZScale());
        row.setCameraState(writeJson(bookmark.camera()));
        row.setLayerState(writeJson(bookmark.layerStates()));
        row.setCreatedAt(UtcTime.toDb(bookmark.createdAt()));
        row.setUpdatedAt(UtcTime.toDb(bookmark.updatedAt()));
        return row;
    }

    private String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("书签状态序列化失败", e);
        }
    }

    private <T> T readJson(String json, Class<T> type) {
        try {
            return objectMapper.readValue(json, type);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("书签状态反序列化失败", e);
        }
    }

    private <T> T readJson(String json, TypeReference<T> type) {
        try {
            return objectMapper.readValue(json, type);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("书签状态反序列化失败", e);
        }
    }
}
