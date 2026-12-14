package com.geomine3d.domain.borehole;

import com.geomine3d.domain.port.BoreholeRepository;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import org.springframework.stereotype.Service;

import java.util.List;

/** 钻孔只读用例：先校验项目/版本归属，再按版本读取。 */
@Service
public class BoreholeQueryService {

    private final ProjectService projectService;
    private final VersionService versionService;
    private final BoreholeRepository boreholeRepository;

    public BoreholeQueryService(ProjectService projectService,
                                VersionService versionService,
                                BoreholeRepository boreholeRepository) {
        this.projectService = projectService;
        this.versionService = versionService;
        this.boreholeRepository = boreholeRepository;
    }

    public enum Scope { SNAPSHOT, RESOURCE }

    public List<Borehole> list(long projectId, long versionId, Scope scope) {
        projectService.get(projectId);
        // 版本必须属于该项目，否则统一 404
        versionService.get(projectId, versionId);
        return scope == Scope.RESOURCE
                ? boreholeRepository.findResources(versionId)
                : boreholeRepository.findByVersionId(versionId);
    }
}
