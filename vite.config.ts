import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves project sites from /<repository>/, while local
  // development and username.github.io sites are served from /.
  base: (() => {
    const repository = process.env.GITHUB_REPOSITORY?.split('/')[1]
    const owner = process.env.GITHUB_REPOSITORY?.split('/')[0]
    return process.env.GITHUB_ACTIONS === 'true' && repository && owner && repository !== `${owner}.github.io`
      ? `/${repository}/`
      : '/'
  })(),
})
