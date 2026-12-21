vim.filetype.add({ extension = { qk = "quicksilver" } })
vim.api.nvim_create_autocmd("FileType", {
  pattern = "quicksilver",
  callback = function(event)
    local root = vim.fs.root(event.buf, { ".git" }) or vim.fn.getcwd()
    local built = vim.fs.joinpath(root, ".mercury", "bin", "quickls")
    local server = vim.fn.executable(built) == 1 and built or "quickls"
    vim.lsp.start({ name = "quickls", cmd = { server }, cmd_cwd = root, root_dir = root })
  end,
})
