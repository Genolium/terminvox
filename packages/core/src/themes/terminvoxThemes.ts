import type { TerminalTheme } from "../models/vault.js";

type ThemeTuple = [
  id: string,
  name: string,
  category: TerminalTheme["category"],
  isDark: boolean,
  bg: string,
  fg: string,
  cursor: string,
  sel: string,
  ansi8: [string, string, string, string, string, string, string, string],
  bright8?: [string, string, string, string, string, string, string, string]
];

function makeTheme(tuple: ThemeTuple): TerminalTheme {
  const [id, name, category, isDark, background, foreground, cursor, selectionBackground, a, b] = tuple;
  const br = b ?? a;
  return {
    id,
    name,
    category,
    isDark,
    background,
    foreground,
    cursor,
    cursorAccent: background,
    selectionBackground,
    black: a[0],
    red: a[1],
    green: a[2],
    yellow: a[3],
    blue: a[4],
    magenta: a[5],
    cyan: a[6],
    white: a[7],
    brightBlack: br[0],
    brightRed: br[1],
    brightGreen: br[2],
    brightYellow: br[3],
    brightBlue: br[4],
    brightMagenta: br[5],
    brightCyan: br[6],
    brightWhite: br[7],
  };
}

const THEME_DEFS: ThemeTuple[] = [
  // Core (13)
  ["terminvox-aether", "Terminvox Aether", "core", true, "#0B0C0E", "#E4E4E7", "#34D399", "#27303F",
    ["#18181B", "#F87171", "#34D399", "#FBBF24", "#60A5FA", "#C084FC", "#38BDF8", "#E4E4E7"],
    ["#52525B", "#FCA5A5", "#6EE7B7", "#FDE68A", "#93C5FD", "#D8B4FE", "#7DD3FC", "#FAFAFA"]],
  ["terminvox-dark", "Terminvox Dark", "core", true, "#141724", "#DCE2F0", "#00D68F", "#2B324A",
    ["#1F2437", "#FF5C5C", "#00D68F", "#FFB84D", "#4D8BFF", "#B066FF", "#2DE2E6", "#DCE2F0"],
    ["#4E587A", "#FF8080", "#33E6A8", "#FFCC70", "#73A4FF", "#C48AFF", "#66ECEF", "#FFFFFF"]],
  ["terminvox-light", "Terminvox Light", "core", false, "#F7F8FA", "#1C212E", "#009E6B", "#D9E2F3",
    ["#2B3242", "#D92B2B", "#00875A", "#B86E00", "#1E66F5", "#8839EF", "#008B94", "#6B7280"],
    ["#4B5563", "#EF4444", "#10B981", "#D97706", "#3B82F6", "#A855F7", "#06B6D4", "#111827"]],
  ["classic-dark", "Classic Dark", "core", true, "#111111", "#E5E5E5", "#FFFFFF", "#333333",
    ["#000000", "#C91B00", "#00C200", "#C7C400", "#2A68C8", "#C930C7", "#00C5C7", "#C7C7C7"],
    ["#686868", "#FF6E67", "#5FFA68", "#FFFC67", "#6871FF", "#FF77FF", "#60FDFF", "#FFFFFF"]],
  ["classic-light", "Classic Light", "core", false, "#FAF9F6", "#181816", "#D9381E", "#E2DFD7",
    ["#181816", "#C82829", "#15803D", "#A16207", "#0F52BA", "#7E22CE", "#0E7490", "#6E6B64"],
    ["#57554F", "#DC2626", "#16A34A", "#CA8A04", "#2563EB", "#9333EA", "#0891B2", "#121210"]],
  ["pro", "Pro", "core", true, "#000000", "#F2F2F2", "#4D4D4D", "#414141",
    ["#000000", "#990000", "#00A600", "#999900", "#2020D0", "#B200B2", "#00A6B2", "#BFBFBF"],
    ["#666666", "#E50000", "#00D900", "#E5E500", "#3B5BFF", "#E500E5", "#00E5E5", "#E5E5E5"]],
  ["novel", "Novel", "core", false, "#DFDBC3", "#3B2322", "#3B2322", "#A4A390",
    ["#000000", "#CC0000", "#009600", "#D06B00", "#0000CC", "#CC00CC", "#0087CC", "#CCCCCC"],
    ["#808080", "#CC0000", "#009600", "#D06B00", "#0000CC", "#CC00CC", "#0087CC", "#FFFFFF"]],
  ["ocean", "Ocean", "core", true, "#224FBC", "#FFFFFF", "#7F7F7F", "#216DFF",
    ["#000000", "#990000", "#00A600", "#999900", "#0000B2", "#B200B2", "#00A6B2", "#BFBFBF"],
    ["#666666", "#E50000", "#00D900", "#E5E500", "#0000FF", "#E500E5", "#00E5E5", "#E5E5E5"]],
  ["homebrew", "Homebrew", "core", true, "#000000", "#00FF00", "#23FF18", "#0900E9",
    ["#000000", "#990000", "#00A600", "#999900", "#0000B2", "#B200B2", "#00A6B2", "#BFBFBF"],
    ["#666666", "#E50000", "#00D900", "#E5E500", "#0000FF", "#E500E5", "#00E5E5", "#E5E5E5"]],
  ["grass", "Grass", "core", true, "#13773D", "#FFF0A5", "#8C2800", "#B64926",
    ["#000000", "#BB0000", "#00BB00", "#E7B000", "#0000BB", "#950062", "#00BBBB", "#BBBBBB"],
    ["#555555", "#BB0000", "#00BB00", "#E7B000", "#0000BB", "#FF55FF", "#55FFFF", "#FFFFFF"]],
  ["man-page", "Man Page", "core", false, "#FEF49C", "#000000", "#7F7F7F", "#CAC07A",
    ["#000000", "#CC0000", "#00A600", "#999900", "#0000B2", "#B200B2", "#00A6B2", "#CCCCCC"],
    ["#666666", "#E50000", "#00D900", "#E5E500", "#0000FF", "#E500E5", "#00E5E5", "#E5E5E5"]],
  ["red-sands", "Red Sands", "core", true, "#7A251E", "#D7C9A7", "#FFFFFF", "#A4A390",
    ["#000000", "#FF3F00", "#00BB00", "#E7B000", "#0072FF", "#BB00BB", "#00BBBB", "#BBBBBB"],
    ["#555555", "#BB0000", "#00BB00", "#E7B000", "#0072AE", "#FF55FF", "#55FFFF", "#FFFFFF"]],
  ["silver-aerogel", "Silver Aerogel", "core", false, "#7F7F7F", "#000000", "#E5E5E5", "#616262",
    ["#000000", "#990000", "#00A600", "#999900", "#0000B2", "#B200B2", "#00A6B2", "#BFBFBF"],
    ["#666666", "#E50000", "#00D900", "#E5E500", "#0000FF", "#E500E5", "#00E5E5", "#E5E5E5"]],

  // Dev Classics (12)
  ["dracula", "Dracula", "dev", true, "#282A36", "#F8F8F2", "#F8F8F2", "#44475A",
    ["#21222C", "#FF5555", "#50FA7B", "#F1FA8C", "#BD93F9", "#FF79C6", "#8BE9FD", "#F8F8F2"],
    ["#6272A4", "#FF6E6E", "#69FF94", "#FFFFA5", "#D6ACFF", "#FF92DF", "#A4FFFF", "#FFFFFF"]],
  ["nord-dark", "Nord Dark", "dev", true, "#2E3440", "#D8DEE9", "#D8DEE9", "#434C5E",
    ["#3B4252", "#BF616A", "#A3BE8C", "#EBCB8B", "#81A1C1", "#B48EAD", "#88C0D0", "#E5E9F0"],
    ["#4C566A", "#BF616A", "#A3BE8C", "#EBCB8B", "#81A1C1", "#B48EAD", "#8FBCBB", "#ECEFF4"]],
  ["nord-light", "Nord Light", "dev", false, "#ECEFF4", "#2E3440", "#4C566A", "#D8DEE9",
    ["#3B4252", "#BF616A", "#5F8D4E", "#B48A1E", "#5E81AC", "#9E6B98", "#4D93A8", "#2E3440"],
    ["#4C566A", "#B84752", "#4F7D3E", "#9C7514", "#4A6E9C", "#8A5684", "#3B7E94", "#1F242D"]],
  ["monokai", "Monokai", "dev", true, "#272822", "#F8F8F2", "#F8F8F0", "#49483E",
    ["#272822", "#F92672", "#A6E22E", "#F4BF75", "#66D9EF", "#AE81FF", "#A1EFE4", "#F8F8F2"],
    ["#75715E", "#F92672", "#A6E22E", "#F4BF75", "#66D9EF", "#AE81FF", "#A1EFE4", "#F9F8F5"]],
  ["solarized-dark", "Solarized Dark", "dev", true, "#002B36", "#839496", "#93A1A1", "#073642",
    ["#073642", "#DC322F", "#859900", "#B58900", "#268BD2", "#D33682", "#2AA198", "#EEE8D5"],
    ["#002B36", "#CB4B16", "#586E75", "#657B83", "#839496", "#6C71C4", "#93A1A1", "#FDF6E3"]],
  ["solarized-light", "Solarized Light", "dev", false, "#FDF6E3", "#657B83", "#586E75", "#EEE8D5",
    ["#073642", "#DC322F", "#859900", "#B58900", "#268BD2", "#D33682", "#2AA198", "#EEE8D5"],
    ["#002B36", "#CB4B16", "#586E75", "#657B83", "#839496", "#6C71C4", "#93A1A1", "#FDF6E3"]],
  ["gruvbox-dark", "Gruvbox Dark", "dev", true, "#282828", "#EBDBB2", "#EBDBB2", "#504945",
    ["#282828", "#CC241D", "#98971A", "#D79921", "#458588", "#B16286", "#689D6A", "#A89984"],
    ["#928374", "#FB4934", "#B8BB26", "#FABD2F", "#83A598", "#D3869B", "#8EC07C", "#EBDBB2"]],
  ["gruvbox-light", "Gruvbox Light", "dev", false, "#FBF1C7", "#3C3836", "#3C3836", "#EBDBB2",
    ["#FBF1C7", "#CC241D", "#98971A", "#D79921", "#458588", "#B16286", "#689D6A", "#7C6F64"],
    ["#928374", "#9D0006", "#79740E", "#B57614", "#076678", "#8F3F71", "#427B58", "#3C3836"]],
  ["one-dark", "One Dark (Atom)", "dev", true, "#282C34", "#ABB2BF", "#528BFF", "#3E4451",
    ["#282C34", "#E06C75", "#98C379", "#E5C07B", "#61AFEF", "#C678DD", "#56B6C2", "#ABB2BF"],
    ["#5C6370", "#E06C75", "#98C379", "#E5C07B", "#61AFEF", "#C678DD", "#56B6C2", "#FFFFFF"]],
  ["one-light", "One Light (Atom)", "dev", false, "#FAFAFA", "#383A42", "#526FFF", "#E5E5E6",
    ["#383A42", "#E45649", "#50A14F", "#C18401", "#4078F2", "#A626A4", "#0184BC", "#FAFAFA"],
    ["#4F525E", "#E06C75", "#98C379", "#E5C07B", "#61AFEF", "#C678DD", "#56B6C2", "#FFFFFF"]],
  ["material-dark", "Material Dark", "dev", true, "#263238", "#EEFFFF", "#FFCC00", "#546E7A",
    ["#263238", "#FF5370", "#C3E88D", "#FFCB6B", "#82AAFF", "#C792EA", "#89DDFF", "#EEFFFF"],
    ["#546E7A", "#FF5370", "#C3E88D", "#FFCB6B", "#82AAFF", "#C792EA", "#89DDFF", "#FFFFFF"]],
  ["material-light", "Material Light", "dev", false, "#FAFAFA", "#546E7A", "#00BCD4", "#CFD8DC",
    ["#263238", "#E53935", "#91B859", "#FFB62C", "#6182B8", "#7C4DFF", "#39ADB5", "#90A4AE"],
    ["#546E7A", "#FF5370", "#91B859", "#E2931D", "#6182B8", "#9C3EDA", "#39ADB5", "#263238"]],

  // Modern (14)
  ["catppuccin-mocha", "Catppuccin Mocha", "modern", true, "#1E1E2E", "#CDD6F4", "#F5E0DC", "#45475A",
    ["#45475A", "#F38BA8", "#A6E3A1", "#F9E2AF", "#89B4FA", "#F5C2E7", "#94E2D5", "#BAC2DE"],
    ["#585B70", "#F38BA8", "#A6E3A1", "#F9E2AF", "#89B4FA", "#F5C2E7", "#94E2D5", "#A6ADC8"]],
  ["catppuccin-macchiato", "Catppuccin Macchiato", "modern", true, "#24273A", "#CAD3F5", "#F4DBD6", "#494D64",
    ["#494D64", "#ED8796", "#A6DA95", "#EED49F", "#8AADF4", "#F5BDE6", "#8BD5CA", "#B8C0E0"],
    ["#5B6078", "#ED8796", "#A6DA95", "#EED49F", "#8AADF4", "#F5BDE6", "#8BD5CA", "#A5ADCB"]],
  ["catppuccin-frappe", "Catppuccin Frappe", "modern", true, "#303446", "#C6D0F5", "#F2D5CF", "#51576D",
    ["#51576D", "#E78284", "#A6D189", "#E5C890", "#8CAAEE", "#F4B8E4", "#81C8BE", "#B5BFE2"],
    ["#626880", "#E78284", "#A6D189", "#E5C890", "#8CAAEE", "#F4B8E4", "#81C8BE", "#A5ADCE"]],
  ["catppuccin-latte", "Catppuccin Latte", "modern", false, "#EFF1F5", "#4C4F69", "#DC8A78", "#CCD0DA",
    ["#5C5F77", "#D20F39", "#40A02B", "#DF8E1D", "#1E66F5", "#EA76CB", "#179299", "#ACB0BE"],
    ["#6C6F85", "#D20F39", "#40A02B", "#DF8E1D", "#1E66F5", "#EA76CB", "#179299", "#BCC0CC"]],
  ["ayu-dark", "Ayu Dark", "modern", true, "#0B0E14", "#BFBDB6", "#E6B450", "#1E2530",
    ["#01060E", "#EA6C73", "#91B362", "#F9AF4F", "#53BDFA", "#FAE994", "#90E1C6", "#C7C7C7"],
    ["#686868", "#F07178", "#C2D94C", "#FFB454", "#59C2FF", "#FFEE99", "#95E6CB", "#FFFFFF"]],
  ["ayu-mirage", "Ayu Mirage", "modern", true, "#1F2430", "#CBCCC6", "#FFCC66", "#33415E",
    ["#191E2A", "#ED8274", "#A6CC70", "#FAD07B", "#6DCbfa", "#CFBFA4", "#90E1C6", "#C7C7C7"],
    ["#686868", "#F28779", "#BAE67E", "#FFD580", "#73D0FF", "#D4BFFF", "#95E6CB", "#FFFFFF"]],
  ["ayu-light", "Ayu Light", "modern", false, "#FAFAFA", "#5C6166", "#FF9940", "#E3E7EC",
    ["#000000", "#F07171", "#86B300", "#F2AE49", "#399EE6", "#A37ACC", "#4CBF99", "#C7C7C7"],
    ["#686868", "#F51818", "#99BF4D", "#FA8D3E", "#55B4D4", "#A37ACC", "#4CBF99", "#24292F"]],
  ["flexoki-dark", "Flexoki Dark", "modern", true, "#100F0F", "#CECDC3", "#DA702C", "#282726",
    ["#100F0F", "#D14D41", "#879A39", "#D0A215", "#4385BE", "#CE5D97", "#3AA99F", "#CECDC3"],
    ["#575653", "#AF3029", "#66800B", "#AD8301", "#205EA6", "#A02F6F", "#24837B", "#FFFCF0"]],
  ["flexoki-light", "Flexoki Light", "modern", false, "#FFFCF0", "#100F0F", "#DA702C", "#E6E4D9",
    ["#100F0F", "#AF3029", "#66800B", "#AD8301", "#205EA6", "#A02F6F", "#24837B", "#CECDC3"],
    ["#6F6E69", "#D14D41", "#879A39", "#D0A215", "#4385BE", "#CE5D97", "#3AA99F", "#100F0F"]],
  ["tokyo-night", "Tokyo Night", "modern", true, "#1A1B26", "#C0CAF5", "#C0CAF5", "#33467C",
    ["#15161E", "#F7768E", "#9ECE6A", "#E0AF68", "#7AA2F7", "#BB9AF7", "#7DCFFF", "#A9B1D6"],
    ["#414868", "#F7768E", "#9ECE6A", "#E0AF68", "#7AA2F7", "#BB9AF7", "#7DCFFF", "#C0CAF5"]],
  ["tokyo-night-storm", "Tokyo Night Storm", "modern", true, "#24283B", "#C0CAF5", "#C0CAF5", "#2E3C64",
    ["#1D202F", "#F7768E", "#9ECE6A", "#E0AF68", "#7AA2F7", "#BB9AF7", "#7DCFFF", "#A9B1D6"],
    ["#414868", "#F7768E", "#9ECE6A", "#E0AF68", "#7AA2F7", "#BB9AF7", "#7DCFFF", "#C0CAF5"]],
  ["rose-pine", "Rosé Pine", "modern", true, "#191724", "#E0DEF4", "#524F67", "#2A283E",
    ["#26233A", "#EB6F92", "#31748F", "#F6C177", "#9CCFD8", "#C4A7E7", "#EBBCBA", "#E0DEF4"],
    ["#6E6A86", "#EB6F92", "#31748F", "#F6C177", "#9CCFD8", "#C4A7E7", "#EBBCBA", "#E0DEF4"]],
  ["kanagawa", "Kanagawa", "modern", true, "#1F1F28", "#DCD7BA", "#C8C093", "#2D4F67",
    ["#090618", "#C34043", "#76946A", "#C0A36E", "#7E9CD8", "#957FB8", "#6A9589", "#C8C093"],
    ["#727169", "#E82424", "#98BB6C", "#E6C384", "#7FB4CA", "#938AA9", "#7AA89F", "#DCD7BA"]],
  ["everforest-dark", "Everforest Dark", "modern", true, "#2D353B", "#D3C6AA", "#D3C6AA", "#475258",
    ["#475258", "#E67E80", "#A7C080", "#DBBC7F", "#7FBBB3", "#D699B6", "#83C092", "#D3C6AA"],
    ["#56635F", "#E67E80", "#A7C080", "#DBBC7F", "#7FBBB3", "#D699B6", "#83C092", "#EFE6CE"]],

  // Retro (7)
  ["tomorrow-night", "Tomorrow Night", "retro", true, "#1D1F21", "#C5C8C6", "#C5C8C6", "#373B41",
    ["#1D1F21", "#CC6666", "#B5BD68", "#F0C674", "#81A2BE", "#B294BB", "#8ABEB7", "#C5C8C6"],
    ["#666666", "#CC6666", "#B5BD68", "#F0C674", "#81A2BE", "#B294BB", "#8ABEB7", "#FFFFFF"]],
  ["tomorrow", "Tomorrow", "retro", false, "#FFFFFF", "#4D4D4C", "#4D4D4C", "#D6D6D6",
    ["#000000", "#C82829", "#718C00", "#EAB700", "#4271AE", "#8959A8", "#3E999F", "#FFFFFF"],
    ["#8E908C", "#C82829", "#718C00", "#EAB700", "#4271AE", "#8959A8", "#3E999F", "#FFFFFF"]],
  ["twilight", "Twilight", "retro", true, "#141414", "#FFFFD4", "#FFFFFF", "#323232",
    ["#141414", "#C06D44", "#AFB97A", "#C2A86C", "#44474A", "#B4BE7C", "#778385", "#FFFFD4"],
    ["#262626", "#DE7C4C", "#CCD88C", "#E2C47E", "#5A5E62", "#D0DC8E", "#8A989B", "#FFFFD4"]],
  ["zenburn", "Zenburn", "retro", true, "#3F3F3F", "#DCDCCC", "#73635A", "#21322F",
    ["#4D4D4D", "#705050", "#60B48A", "#F0DFAF", "#506070", "#DC8CC3", "#8CD0D3", "#DCDCCC"],
    ["#709080", "#DCA3A3", "#C3BF9F", "#E0CF9F", "#94BFF3", "#EC93D3", "#93E0E3", "#FFFFFF"]],
  ["cobalt2", "Cobalt2", "retro", true, "#193549", "#FFFFFF", "#FFC600", "#0050A4",
    ["#000000", "#FF0000", "#38DE21", "#FFE50A", "#1460D2", "#FF005D", "#00BBBB", "#BBBBBB"],
    ["#555555", "#F40E17", "#3BD01D", "#EDC809", "#5555FF", "#FF55FF", "#6AE3FA", "#FFFFFF"]],
  ["ubuntu", "Ubuntu", "retro", true, "#300A24", "#EEEEEE", "#BBBBBB", "#B5D5FF",
    ["#2E3436", "#CC0000", "#4E9A06", "#C4A000", "#3465A4", "#75507B", "#06989A", "#D3D7CF"],
    ["#555753", "#EF2929", "#8AE234", "#FCE94F", "#729FCF", "#AD7FA8", "#34E2E2", "#EEEEEC"]],
  ["matrix", "Matrix (Hacker Green)", "retro", true, "#040804", "#00FF41", "#00FF41", "#0A3A12",
    ["#040804", "#008F11", "#00FF41", "#66FF88", "#00CC33", "#00AA2B", "#39FF14", "#B8FFC9"],
    ["#1A4D1E", "#00B317", "#39FF14", "#88FF99", "#00FF41", "#22DD44", "#66FF88", "#E6FFEE"]],

  // Specialty & Seasonal Terminvox Themes (17)
  ["cyberpunk", "Cyberpunk", "specialty", true, "#14081A", "#00F0FF", "#FF2A6D", "#391347",
    ["#1F1229", "#FF2A6D", "#05D9E8", "#F9C80E", "#7B2CBF", "#FF00A0", "#00F0FF", "#E2D4F0"],
    ["#533A6B", "#FF5E91", "#65F3FF", "#FFE14D", "#9D4EDD", "#FF66C4", "#80F7FF", "#FFFFFF"]],
  ["cyberpunk-scarlet", "Cyberpunk Scarlet", "specialty", true, "#14070B", "#FFE4E8", "#FF1E56", "#3D101D",
    ["#240E14", "#FF1E56", "#05D9E8", "#FFC947", "#FF6B6B", "#FF4D8D", "#38BDF8", "#F8D7DD"],
    ["#6B3544", "#FF4D79", "#5CEEF7", "#FFDC7A", "#FF9494", "#FF80AE", "#7DD3FC", "#FFFFFF"]],
  ["manhattan", "Manhattan", "specialty", true, "#16181D", "#E3E6EC", "#F5B041", "#2C313C",
    ["#1F222A", "#E06C75", "#73C991", "#F5B041", "#61AFEF", "#B392F0", "#56B6C2", "#D7DAE0"],
    ["#5C6370", "#F07178", "#98C379", "#FFD166", "#79B8FF", "#C792EA", "#73DACA", "#FFFFFF"]],
  ["plastic-world", "Plastic World", "specialty", true, "#1E1F29", "#F8F8F2", "#FF79C6", "#393B4E",
    ["#282A36", "#FF5555", "#50FA7B", "#F1FA8C", "#6272A4", "#FF79C6", "#8BE9FD", "#F8F8F2"],
    ["#565973", "#FF6E6E", "#69FF94", "#FFFFA5", "#8B9CE0", "#FF92DF", "#A4FFFF", "#FFFFFF"]],
  ["diwali", "Diwali", "specialty", true, "#1A120B", "#FFF3DC", "#FF9F1C", "#3E2A17",
    ["#291C11", "#FF4E50", "#A7E05E", "#FFB703", "#F4A261", "#E76F51", "#F9C74F", "#FCE8C7"],
    ["#6B4E34", "#FF7577", "#C1EC86", "#FFD147", "#F7BA85", "#F0917A", "#FFE085", "#FFFFFF"]],
  ["movember", "Movember", "specialty", true, "#181412", "#EADFD7", "#D97706", "#332924",
    ["#241D1A", "#C84B31", "#8FB339", "#D97706", "#6B8EAE", "#B56576", "#7EBDC2", "#DFD3C8"],
    ["#5E4D45", "#E06A52", "#A9CB54", "#F59E0B", "#8EB0CE", "#D18696", "#A1D4D8", "#FFF9F5"]],
  ["halloween", "Halloween", "specialty", true, "#141016", "#F7EDE2", "#FF6D00", "#302338",
    ["#1F1924", "#FF4D4D", "#80ED99", "#FF9E00", "#9D4EDD", "#FF6D00", "#57CC99", "#EADBC8"],
    ["#574A63", "#FF7575", "#A6F4B8", "#FFB733", "#B975F0", "#FF8E33", "#7EDEB4", "#FFFFFF"]],
  ["dia-de-muertos", "Dia De Muertos", "specialty", true, "#140D1A", "#FAF0E6", "#FF3D7F", "#331D42",
    ["#24172E", "#FF3D7F", "#00E5A3", "#FFD166", "#5E60CE", "#F72585", "#4CC9F0", "#F4E6D8"],
    ["#5C4270", "#FF6B9D", "#4DF0C1", "#FFE08F", "#8082E3", "#FA5EA6", "#7AD9F5", "#FFFFFF"]],
  ["liberty-overcast", "Liberty Overcast", "specialty", true, "#16181A", "#D6D8DC", "#E09F3E", "#2C3238",
    ["#1F2225", "#C94C4C", "#6A9955", "#E09F3E", "#5C7C99", "#8E6F8E", "#568E94", "#C2C6CE"],
    ["#5A6068", "#E06C6C", "#87B872", "#F2B85E", "#7B9DBB", "#AD8CAD", "#72AEB5", "#EAECEF"]],
  ["vinewood-sunburst", "Vinewood Sunburst", "specialty", true, "#121820", "#E8EEF2", "#4DBE68", "#273A4A",
    ["#1A232E", "#E65F45", "#4DBE68", "#F59E0B", "#3898EC", "#B565D8", "#2CC8BA", "#D3DFE8"],
    ["#55687C", "#FF8168", "#6EE089", "#FBBF24", "#64B4F6", "#CE8AE8", "#5AE0D4", "#FFFFFF"]],
  ["leonida-vice", "Leonida Vice", "specialty", true, "#160F24", "#FCEEFF", "#FF2E93", "#3A1C5A",
    ["#221738", "#FF2E93", "#22F3B3", "#FFB84D", "#4F8BFF", "#C84BFF", "#00E5FF", "#E9DAF5"],
    ["#6B5091", "#FF64AF", "#69FAD0", "#FFD07D", "#7CA8FF", "#DA80FF", "#66F0FF", "#FFFFFF"]],
  ["tartarus-midnight", "Tartarus Midnight", "specialty", true, "#0A1326", "#E2F1FF", "#00B4FF", "#16305A",
    ["#101E3B", "#FF5268", "#2EE59D", "#F4C95D", "#2E86FF", "#7B68EE", "#00B4FF", "#CDE3FA"],
    ["#4B6799", "#FF7A8B", "#63F0B8", "#FFD97D", "#5FA4FF", "#9B8DF5", "#4CD0FF", "#FFFFFF"]],
  ["inaba-broadcast", "Inaba Broadcast", "specialty", true, "#16140E", "#F7F3D8", "#FFD600", "#3D3514",
    ["#242014", "#EF4747", "#52D16B", "#FFD600", "#3B9EFF", "#FF66B2", "#34D8EB", "#EAE2B7"],
    ["#6E6545", "#FF7070", "#7CE490", "#FFE44D", "#6BB8FF", "#FF8FC7", "#6CE5F3", "#FFFDF0"]],
  ["shibuya-phantom", "Shibuya Phantom", "specialty", true, "#0C0C0E", "#F7F7F7", "#E60026", "#3E1119",
    ["#1A1A1F", "#E60026", "#4BE38D", "#F5C400", "#3E8BFF", "#D9368B", "#2ED4E6", "#E5E5E5"],
    ["#666670", "#FF3355", "#7AEBA9", "#FFD633", "#6AA7FF", "#ED64AC", "#68E3F0", "#FFFFFF"]],
  ["capital-phosphor", "Capital Phosphor", "specialty", true, "#071108", "#42FF88", "#7BFFAD", "#173B21",
    ["#0D2212", "#FF6B57", "#3BFF82", "#D4E85B", "#4DD2A8", "#7BE89A", "#2CE6A6", "#B6F7C8"],
    ["#2E6E3F", "#FF8E7E", "#7BFFAD", "#EBF78B", "#7EE8C7", "#A8F5BC", "#6BF2C4", "#E6FFEE"]],
  ["mojave-amber", "Mojave Amber", "specialty", true, "#130C05", "#FFB642", "#FFD37A", "#3D2710",
    ["#24170A", "#F05D43", "#C7B446", "#FFB642", "#D98E32", "#E37A59", "#E6A856", "#F7D9A8"],
    ["#6E4B22", "#FF846B", "#E0CE6A", "#FFD37A", "#F2AF5C", "#F59C7E", "#F7C57E", "#FFF2D6"]],
  ["commonwealth-cobalt", "Commonwealth Cobalt", "specialty", true, "#0A1424", "#DCE8FA", "#F7CA44", "#1D355C",
    ["#13243D", "#E8564A", "#4CE396", "#F7CA44", "#3B8CE8", "#A67EE8", "#3FD4DE", "#C6D8F2"],
    ["#3E5F8F", "#FF7B70", "#7CF2B4", "#FFE07A", "#6DB0FF", "#C2A3F5", "#76E6EE", "#F5F9FF"]],
];

export const TERMINVOX_THEMES: TerminalTheme[] = THEME_DEFS.map(makeTheme);

const TERMINVOX_THEMES_MAP = new Map<string, TerminalTheme>(TERMINVOX_THEMES.map((t) => [t.id, t]));

export function getThemeById(id: string | undefined, customThemes: TerminalTheme[] = []): TerminalTheme {
  if (id) {
    const custom = customThemes.find((t) => t.id === id);
    if (custom) return custom;
    const builtin = TERMINVOX_THEMES_MAP.get(id);
    if (builtin) return builtin;
  }
  return TERMINVOX_THEMES[0];
}

function rgbFloatToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, "0").toUpperCase())
      .join("")
  );
}

function sanitizeHexColor(val: string | undefined, fallback: string): string {
  return val && /^#[0-9A-Fa-f]{6}$/.test(val) ? val : fallback;
}

function computeHexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Parses an Apple iTerm2 (.itermcolors) XML plist into a Terminvox TerminalTheme.
 * Supports scientific notation & <integer> values, computes isDark from luminance,
 * caps input size to prevent ReDoS, and uses a Map to avoid prototype collisions.
 */
export function parseItermColorsXml(xmlText: string, themeName: string): TerminalTheme {
  if (xmlText.length > 524_288) {
    throw new Error(".itermcolors XML exceeds maximum allowed size (512 KB)");
  }
  const colors = new Map<string, string>();
  const keyRegex = /<key>([^<]{1,120})<\/key>\s*<dict>([\s\S]{1,2000}?)<\/dict>/g;
  const numTag = "<(?:real|integer)>\\s*([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)\\s*<\\/(?:real|integer)>";
  const rRe = new RegExp(`<key>Red Component<\\/key>\\s*${numTag}`);
  const gRe = new RegExp(`<key>Green Component<\\/key>\\s*${numTag}`);
  const bRe = new RegExp(`<key>Blue Component<\\/key>\\s*${numTag}`);
  let match: RegExpExecArray | null;

  while ((match = keyRegex.exec(xmlText)) !== null) {
    const name = match[1];
    const body = match[2];
    const r = rRe.exec(body);
    const g = gRe.exec(body);
    const b = bRe.exec(body);
    if (r && g && b) {
      const rn = Number(r[1]);
      const gn = Number(g[1]);
      const bn = Number(b[1]);
      if (Number.isFinite(rn) && Number.isFinite(gn) && Number.isFinite(bn)) {
        colors.set(name, rgbFloatToHex(rn, gn, bn));
      }
    }
  }

  const bg = sanitizeHexColor(colors.get("Background Color"), "#0B0C0E");
  const isDark = computeHexLuminance(bg) < 0.35;
  const fg = sanitizeHexColor(colors.get("Foreground Color"), isDark ? "#E4E4E7" : "#111827");
  const cleanName = themeName.replace(/[<>"'&]/g, "").trim().slice(0, 64) || "Imported Theme";
  let slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) {
    let h = 2166136261;
    for (let i = 0; i < cleanName.length; i++) {
      h ^= cleanName.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    slug = `theme-${(h >>> 0).toString(16)}`;
  }

  return {
    id: `custom-${slug}`.slice(0, 64),
    name: cleanName,
    category: "custom",
    isDark,
    background: bg,
    foreground: fg,
    cursor: sanitizeHexColor(colors.get("Cursor Color"), fg),
    cursorAccent: sanitizeHexColor(colors.get("Cursor Text Color"), bg),
    selectionBackground: sanitizeHexColor(colors.get("Selection Color"), isDark ? "#334155" : "#D9E2F3"),
    black: sanitizeHexColor(colors.get("Ansi 0 Color"), "#000000"),
    red: sanitizeHexColor(colors.get("Ansi 1 Color"), "#EF4444"),
    green: sanitizeHexColor(colors.get("Ansi 2 Color"), "#22C55E"),
    yellow: sanitizeHexColor(colors.get("Ansi 3 Color"), "#EAB308"),
    blue: sanitizeHexColor(colors.get("Ansi 4 Color"), "#3B82F6"),
    magenta: sanitizeHexColor(colors.get("Ansi 5 Color"), "#A855F7"),
    cyan: sanitizeHexColor(colors.get("Ansi 6 Color"), "#06B6D4"),
    white: sanitizeHexColor(colors.get("Ansi 7 Color"), "#E5E7EB"),
    brightBlack: sanitizeHexColor(colors.get("Ansi 8 Color"), "#6B7280"),
    brightRed: sanitizeHexColor(colors.get("Ansi 9 Color"), "#F87171"),
    brightGreen: sanitizeHexColor(colors.get("Ansi 10 Color"), "#4ADE80"),
    brightYellow: sanitizeHexColor(colors.get("Ansi 11 Color"), "#FACC15"),
    brightBlue: sanitizeHexColor(colors.get("Ansi 12 Color"), "#60A5FA"),
    brightMagenta: sanitizeHexColor(colors.get("Ansi 13 Color"), "#C084FC"),
    brightCyan: sanitizeHexColor(colors.get("Ansi 14 Color"), "#22D3EE"),
    brightWhite: sanitizeHexColor(colors.get("Ansi 15 Color"), "#FFFFFF"),
  };
}
