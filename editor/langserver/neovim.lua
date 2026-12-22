if vim.fn.has("nvim-0.9") == 0 then
  vim.api.nvim_create_autocmd("BufReadPost", {
    pattern = "*.qk",
    callback = vim.schedule_wrap(function()
      vim.notify_once("Quicksilver needs Neovim 0.9 or later.", vim.log.levels.WARN)
    end),
  })
  return
end
vim.filetype.add({ extension = { qk = "quicksilver" } })
for kind, look in pairs({ keyword = "Keyword", string = "String", number = "Number" }) do
  vim.api.nvim_set_hl(0, "@lsp.type." .. kind, { link = look, default = true })
end
vim.api.nvim_create_autocmd("FileType", {
  pattern = "quicksilver",
  callback = function(event)
    local file = vim.api.nvim_buf_get_name(event.buf)
    if vim.bo[event.buf].buftype ~= "" or file == "" then
      return
    end
    local git = vim.fs.find(".git", { path = vim.fs.dirname(file), upward = true })[1]
    local root = vim.fs.dirname(git or file)
    vim.lsp.start({ name = "quickls", cmd = { vim.g.quickls }, cmd_cwd = root, root_dir = root })
  end,
})
vim.api.nvim_create_autocmd({ "BufEnter", "FocusGained" }, {
  pattern = "*.qk",
  callback = function(event)
    vim.lsp.buf_notify(event.buf, "workspace/didChangeWatchedFiles", { changes = {} })
  end,
})
