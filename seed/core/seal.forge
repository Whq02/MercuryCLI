:shak G #3000 + ;
:shah G #3100 + ;
:shaw G #3120 + ;
:shat G #3300 + ;
:shaput !n D @n X v #4 + ;

:shainit
 shak
 #428a2f98 shaput #71374491 shaput #b5c0fbcf shaput #e9b5dba5 shaput
 #3956c25b shaput #59f111f1 shaput #923f82a4 shaput #ab1c5ed5 shaput
 #d807aa98 shaput #12835b01 shaput #243185be shaput #550c7dc3 shaput
 #72be5d74 shaput #80deb1fe shaput #9bdc06a7 shaput #c19bf174 shaput
 #e49b69c1 shaput #efbe4786 shaput #0fc19dc6 shaput #240ca1cc shaput
 #2de92c6f shaput #4a7484aa shaput #5cb0a9dc shaput #76f988da shaput
 #983e5152 shaput #a831c66d shaput #b00327c8 shaput #bf597fc7 shaput
 #c6e00bf3 shaput #d5a79147 shaput #06ca6351 shaput #14292967 shaput
 #27b70a85 shaput #2e1b2138 shaput #4d2c6dfc shaput #53380d13 shaput
 #650a7354 shaput #766a0abb shaput #81c2c92e shaput #92722c85 shaput
 #a2bfe8a1 shaput #a81a664b shaput #c24b8b70 shaput #c76c51a3 shaput
 #d192e819 shaput #d6990624 shaput #f40e3585 shaput #106aa070 shaput
 #19a4c116 shaput #1e376c08 shaput #2748774c shaput #34b0bcb5 shaput
 #391c0cb3 shaput #4ed8aa4a shaput #5b9cca4f shaput #682e6ff3 shaput
 #748f82ee shaput #78a5636f shaput #84c87814 shaput #8cc70208 shaput
 #90befffa shaput #a4506ceb shaput #bef9a3f7 shaput #c67178f2 shaput P
;

:rev32
 !x @x #ff & #18 < @x #ff00 & #8 < ~ @x #8 > #ff00 & ~ @x #18 > #ff & ~
;

:ror32 !n !x @x @n > @x #20 @n - < ~ #ffffffff & ;
:shaadd !a @a w + @a v ;

:shablock
 !p #0 !j
 (
  @p @j + w rev32 shaw @j + v
  @j #4 + !j @j #40 L
 )
 (
  shaw @j + !p
  @p #3c - w !x @p #8 - w !y
  @x #7 ror32 @x #12 ror32 ^ @x #3 > ^
  @y #11 ror32 @y #13 ror32 ^ @y #a > ^ +
  @p #40 - w + @p #1c - w + @p v
  @j #4 + !j @j #100 L
 )
 shah w !a shah #4 + w !b shah #8 + w !c shah #c + w !d
 shah #10 + w !e shah #14 + w !f shah #18 + w !g shah #1c + w !h
 #0 !j
 (
  @e #6 ror32 @e #b ror32 ^ @e #19 ror32 ^
  @f @g ^ @e & @g ^ + @h + shak @j + w + shaw @j + w + !t
  @a #2 ror32 @a #d ror32 ^ @a #16 ror32 ^
  @a @b & @a @b ^ @c & ^ + !u
  @g !h @f !g @e !f @d @t + #ffffffff & !e
  @c !d @b !c @a !b @t @u + #ffffffff & !a
  @j #4 + !j @j #100 L
 )
 @a shah shaadd @b shah #4 + shaadd @c shah #8 + shaadd @d shah #c + shaadd
 @e shah #10 + shaadd @f shah #14 + shaadd @g shah #18 + shaadd @h shah #1c + shaadd
;

:sha256
 !d !n !p
 shah #6a09e667 shaput #bb67ae85 shaput #3c6ef372 shaput #a54ff53a shaput
 #510e527f shaput #9b05688c shaput #1f83d9ab shaput #5be0cd19 shaput P
 @n #3 < !l
 (
  @n #40 L [ #0 | @p shablock @p #40 + !p @n #40 - !n #1 ]
 )
 #0 !j ( #0 shat @j + s @j #8 + !j @j #80 L )
 @p shat @n copy #80 shat @n + c
 @n #38 L [ #40 | #80 ] !z
 @l rev32 shat @z + #4 - v shat shablock @z #80 = [ shat #40 + shablock ]
 #0 !j ( shah @j + w rev32 @d @j + v @j #4 + !j @j #20 L )
;

:alignpage #3fff + #ffffffffffffc000 & ;

:seal
 !n @n alignpage #e > !k @k #5 < #80 + !z
 image @n + !a @a #14 + !d
 #b image #10 + v #258 image #14 + v
 @z #10 + alignpage image #120 + s @z #10 + image #130 + s
 #1d image #268 + v #10 image #26c + v @n image #270 + v @z image #274 + v
 #c00cdefa @a v @z rev32 @a #4 + v #01000000 @a #8 + v
 #0 @a #c + v #14000000 @a #10 + v
 #020cdefa @d v @z #14 - rev32 @d #4 + v #00040200 @d #8 + v
 #02000000 @d #c + v #6c000000 @d #10 + v #58000000 @d #14 + v
 #0 @d #18 + v @k rev32 @d #1c + v @n rev32 @d #20 + v
 #0e000220 @d #24 + v #0 @d #28 + s #0 @d #30 + s #0 @d #38 + s
 #0 @d #40 + s #0 @d #48 + v @n #10 - rev32 @d #4c + v
 #0 @d #50 + v #01000000 @d #54 + v
 #6c69736b63697551 @d #58 + s #726576 @d #60 + v #0 @d #64 + s
 shainit #0 !i
 (
  @n @i #e < - !m #4000 @m L [ #4000 !m ]
  image @i #e < + @m @d #6c + @i #5 < + sha256
  @i #1 + !i @i @k L
 )
 @n @z +
;
