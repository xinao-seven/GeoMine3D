<template>
    <section class="bookmark-panel">
        <header class="bm-head">
            <span>SECTION BOOKMARKS</span>
            <i :title="bookmark.storageLabel">
                <template v-if="bookmark.contextVersionLabel">{{ bookmark.contextVersionLabel }}</template>
            </i>
        </header>

        <div v-if="canEdit" class="bm-save">
            <el-input v-model="bookmark.name" size="small" placeholder="书签名称" :disabled="bookmark.saving"
                @keyup.enter="save" />
            <button class="bm-save-btn" :disabled="bookmark.saving" @click="save">
                {{ editingName ? '覆盖' : '保存' }}
            </button>
        </div>
        <p v-if="canEdit" class="bm-hint">同名覆盖。保存端点、保留侧、竖向倍率、相机位姿与图层状态。</p>

        <ul v-if="bookmark.list.length" class="bm-list">
            <li v-for="item in bookmark.list" :key="item.id"
                :class="{ active: item.id === bookmark.lastRestoredId || item.id === bookmark.lastSavedId }">
                <button class="bm-main" :title="`恢复 ${item.name}`" @click="restore(item.id)">
                    <b>{{ item.name }}</b>
                    <small>{{ formatLine(item) }}</small>
                </button>
                <button v-if="canEdit" class="bm-del" title="删除书签" @click="remove(item.id)">×</button>
            </li>
        </ul>
        <p v-else-if="bookmark.loading" class="bm-empty">书签加载中…</p>
        <p v-else class="bm-empty">暂无书签</p>

        <p v-if="bookmark.autoRestoredId" class="bm-note">已自动恢复上次视图</p>
        <p v-if="bookmark.autoRestoreError" class="bm-note warn">自动恢复失败：{{ bookmark.autoRestoreError }}</p>
        <p v-if="bookmark.versionNotice" class="bm-note warn">{{ bookmark.versionNotice }}</p>
        <p v-if="bookmark.error" class="bm-note warn">{{ bookmark.error }}</p>
    </section>
</template>

<script setup lang="ts">
import { canEdit } from '@/api/javaClient'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useBookmarkStore } from '@/stores/bookmarkStore'
import { setLastBookmarkId } from '@/api/bookmarks'
import type { Bookmark } from '@/api/bookmarks'

/**
 * 剖面书签面板（F3）。
 * 放在「剖面填充」页签左侧对象列表下方：保存/恢复当前剖面视图。
 * 真正的场景读写由 SceneCanvas 注册的视图桥完成，本组件只发命令。
 */
const bookmark = useBookmarkStore()
const router = useRouter()

const editingName = computed(() =>
    Boolean(bookmark.name.trim()) && bookmark.list.some(item => item.name === bookmark.name.trim()))

function formatLine(item: Bookmark) {
    const length = Math.hypot(item.b.x - item.a.x, item.b.y - item.a.y)
    return `${length.toFixed(2)} m · ${item.retainedSide === 'LEFT' ? '左' : '右'}侧 · ${item.displayZScale}×`
}

async function save() {
    await bookmark.saveCurrent()
}

async function restore(id: string) {
    const target = bookmark.list.find(item => item.id === id)
    if (target && bookmark.mode === 'java' && !bookmark.belongsToCurrentVersion(target)) {
        // 跨版本先切顶栏/项目上下文，再在新版本自动恢复同一书签；不能只固定分析版本。
        setLastBookmarkId(bookmark.projectId, id)
        ElMessage.info(`正在切换到书签版本 ${target.modelVersionId}`)
        await router.push({ path: `/workspace/${bookmark.projectId}`, query: { version: target.modelVersionId, mode: 'section' } })
        return
    }
    await bookmark.restoreById(id)
}

async function remove(id: string) {
    await bookmark.removeById(id)
}
</script>

<style scoped>
.bookmark-panel {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid #1e3149;
}

.bm-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 7px;
}

.bm-head span {
    color: #6f8aa6;
    font: 8px Bahnschrift;
    letter-spacing: .13em;
}

.bm-head i {
    font: 8px Bahnschrift;
    font-style: normal;
    color: #57def4;
}

.bm-save {
    display: flex;
    gap: 4px;
}

.bm-save :deep(.el-input) {
    flex: 1;
    min-width: 0;
}

.bm-save :deep(.el-input__wrapper) {
    background: #111d2e;
    box-shadow: 0 0 0 1px #304760 inset;
}

.bm-save :deep(.el-input__inner) { color: #e8f0fa; }

.bm-save-btn {
    flex: none;
    padding: 0 7px;
    border: 1px solid #304760;
    background: #111d2e;
    color: #57def4;
    font-size: 10px;
    cursor: pointer;
}

.bm-save-btn:hover { border-color: #57def4; background: #16263a; }

.bm-save-btn:disabled {
    opacity: .45;
    cursor: default;
}

.bm-hint,
.bm-empty,
.bm-note {
    margin-top: 6px;
    font-size: 9px;
    line-height: 1.55;
    color: #6f8aa6;
}

.bm-note {
    color: #8fa6bd;
}

.bm-note.warn {
    color: #f4c46b;
}

.bm-list {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-height: 150px;
    overflow-y: auto;
}

.bm-list li {
    display: flex;
    align-items: stretch;
    border: 1px solid #1e3149;
    background: #111d2e;
}

.bm-list li.active {
    border-color: rgba(87, 222, 244, .55);
    background: rgba(87, 222, 244, .1);
}

.bm-main {
    flex: 1;
    min-width: 0;
    padding: 5px 6px;
    border: 0;
    background: transparent;
    color: #a9bed4;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.bm-main:hover { color: #e8f0fa; }

.bm-main b {
    font-size: 10px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.bm-main small {
    font: 8px Bahnschrift;
    color: #6f8aa6;
}

.bm-del {
    flex: none;
    width: 20px;
    border: 0;
    border-left: 1px solid #1e3149;
    background: transparent;
    color: #6f8aa6;
    cursor: pointer;
}

.bm-del:hover {
    color: #ff8d7a;
}
</style>
