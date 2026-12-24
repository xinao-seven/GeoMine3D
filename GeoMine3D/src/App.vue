<template>
  <RouterView v-if="account && !account.mustChangePassword && !changing" />
  <main v-else class="login">
    <form @submit.prevent="submit">
      <small>GEOMINE　/　3D</small>
      <h1>{{ account ? '修改密码' : '登录地质工作台' }}</h1>
      <p v-if="account?.mustChangePassword">首次登录请先更换初始密码。</p>
      <el-input v-if="!account" v-model.trim="username" placeholder="用户名" autocomplete="username" required />
      <el-input v-model="password" type="password" placeholder="当前密码" autocomplete="current-password" required />
      <template v-if="account">
        <el-input v-model="next" type="password" placeholder="新密码，至少 12 个字符，最多 72 字节" autocomplete="new-password" required />
        <el-input v-model="confirm" type="password" placeholder="再次输入新密码" autocomplete="new-password" required />
      </template>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-button type="primary" native-type="submit" :loading="busy">{{ account ? '修改并重新登录' : '登录' }}</el-button>
      <el-button v-if="account" :disabled="busy" @click="signOut">退出登录</el-button>
    </form>
  </main>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { account, signIn, signOut, changePassword, changing } from '@/api/javaClient'
const username = ref(''), password = ref(''), next = ref(''), confirm = ref('')
const busy = ref(false), error = ref('')
async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (account.value) {
      if (next.value !== confirm.value || next.value.length < 12 || new TextEncoder().encode(next.value).length > 72)
        throw new Error('请确认新密码长度符合要求，且两次输入一致')
      await changePassword(password.value, next.value)
    } else {
      await signIn(username.value, password.value)
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求失败，请重试'
  } finally {
    busy.value = false
    password.value = next.value = confirm.value = ''
  }
}
</script>

<style scoped>
.login { height:100%; display:grid; place-items:center; background:radial-gradient(ellipse at top,#18352e,#091311 75%) }
.login form { display:grid; gap:18px; width:min(390px,92vw); padding:36px; border:1px solid #34554c; border-radius:16px; background:#10211e; --el-color-primary:#24765d }
.login small { color:#80dac0; letter-spacing:3px }
.login h1 { font-size:24px; margin-bottom:8px }
.login :deep(.el-input__wrapper) { background:#091613; box-shadow:0 0 0 1px #37574f; padding:6px 14px }
.login :deep(input) { color:#ebfff8 }
.login .el-button { margin:0; height:42px }
</style>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, #app {
  width: 100%;
  height: 100%;
  overflow: hidden;
  font-family: 'Noto Sans SC', 'Microsoft YaHei', sans-serif;
  background: #0b0f0c;
  color: #deddd6;
}
</style>
