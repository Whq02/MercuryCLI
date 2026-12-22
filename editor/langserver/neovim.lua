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
local ends = {}
local function start(buffer)
  local file = vim.api.nvim_buf_get_name(buffer)
  if vim.bo[buffer].buftype ~= "" or file == "" then
    return
  end
  local git = vim.fs.find(".git", { path = vim.fs.dirname(file), upward = true })[1]
  local root = vim.fs.dirname(git or file)
  vim.lsp.start({
    name = "quickls",
    cmd = { vim.g.quickls },
    cmd_cwd = root,
    root_dir = root,
    on_exit = function(code, signal)
      if code == 0 and signal == 0 or signal == 15 or vim.v.exiting ~= vim.NIL then
        return
      end
      ends = vim.tbl_filter(function(at)
        return os.time() - at < 180
      end, ends)
      table.insert(ends, os.time())
      if #ends >= 5 then
        vim.defer_fn(function()
          vim.notify("quickls ended 5 times in 3 minutes. The command :edit starts it again.", vim.log.levels.ERROR)
        end, 500)
        return
      end
      vim.defer_fn(function()
        for _, each in ipairs(vim.api.nvim_list_bufs()) do
          if vim.api.nvim_buf_is_loaded(each) and vim.bo[each].filetype == "quicksilver" then
            start(each)
          end
        end
      end, 500)
    end,
  }, { bufnr = buffer })
end
vim.api.nvim_create_autocmd("FileType", {
  pattern = "quicksilver",
  callback = function(event)
    start(event.buf)
  end,
})
vim.api.nvim_create_autocmd({ "BufEnter", "FocusGained" }, {
  pattern = "*.qk",
  callback = function(event)
    vim.lsp.buf_notify(event.buf, "workspace/didChangeWatchedFiles", { changes = {} })
  end,
})
