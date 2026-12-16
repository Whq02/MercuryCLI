:rtstart #0 #0 #0 #0 #0 #1 S P ;

:rtsend
 !n !p !d
 (
  @n #0 = [ R ]
  @d @p @n #0 #0 #0 #4 S !w
  @w #1 - @n L #0 = [ #1 rtstart ]
  @p @w + !p @n @w - !n #1
 )
;

:rtmark G #1170 + c #2 G #1170 + #1 rtsend ;
:rtstderr !s #2 @s rtdata @s rtvalue rtsend ;

:rtlocation
 G #1180 + q !p @p #0 = [ R ]
 #2 @p #8 + @p #4 + w rtsend #3a rtmark
 @p w rtint rtshow rtstderr #3a rtmark #20 rtmark
;

:rtempty
 !n !m rtlocation G #1040 + !p
 #6f62207974706d65 @p s #203a7964 @p #8 + v #2 @p #c rtsend
 @m rtstderr #2e rtmark @n rtstderr #a rtmark #46 rtstart
;

:rtstop
 !e @e #4 L [ rtlocation ] G #1040 + !p
 @e #1 = [
  #756f207865646e69 @p s #6e617220666f2074 @p #8 + s #a6567 @p #10 + v #13
 | @e #2 = [
  #666f20646c656966 @p s #a6c6c756e20 @p #8 + s #e
 | @e #3 = [
  #6e6f697369766964 @p s #6f72657a20796220 @p #8 + s #a @p #10 + c #11
 |
  #6d20666f2074756f @p s #a79726f6d65 @p #8 + s #e
 ] ] ] !n
 #2 @p @n rtsend #46 rtstart
;

:rtalloc
 #7 + #fffffffffffffff8 & !n G #1000 + q !p
 G #1008 + q @p @n + L [
  @n #3fffff + #ffffffffffc00000 & !z
  #0 @z #3 #1002 #ffffffffffffffff #0 #c5 S !p
  @p #ffffffffffffffff = [ #4 rtstop ]
  @p @z + G #1008 + s
 ]
 @p @n + G #1000 + s @p
;

:rtcopy
 !n !d !p
 (
  @n #8 L [
   (
    @n #0 = [ R ]
    @p b @d c @p #1 + !p @d #1 + !d @n #1 - !n #1
   )
  ]
  @p q @d s @p #8 + !p @d #8 + !d @n #8 - !n #1
 )
;

:rtint
 !n @n #400 + !i
 @i #200000 L [
  G #10000 + @i #4 < + !p @p q [ @p R ]
 | #10 rtalloc !p ]
 #1 @p s @n @p #8 + s @p
;

:rtbool
 #0 = #0 = !v G #1100 + @v #4 < + !p #6 @p s @v @p #8 + s @p
;

:rtvalue D [ #8 + q ] ;
:rtdata #10 + q ;
:rtlen D #0 = [ #2 rtstop ] rtvalue rtint ;

:rtstring
 !n !p #18 rtalloc !a #2 @a s @n @a #8 + s @p @a #10 + s @a
;

:rtbyte
 #ff & !v G #2000 + @v #5 < + !p @p q [ @p R ]
 #2 @p s #1 @p #8 + s @p #18 + @p #10 + s @v @p #18 + c @p
;

:rtfromchar rtvalue rtbyte ;

:rtrawcmp
 !b !a @a @b = [ #0 R ] @a @b L [ #ffffffffffffffff R ] #1
;

:rtmemcmp
 !n !b !a
 (
  @n #8 L [ #1 | @a q @b q = #0 = ] [
   (
    @n #0 = [ #0 R ]
    @a b @b b = #0 = [ @a b @b b rtrawcmp R ]
    @a #1 + !a @b #1 + !b @n #1 - !n #1
   )
  ]
  @a #8 + !a @b #8 + !b @n #8 - !n #1
 )
;

:rtcmp
 !b !a @a @b = [ #0 R ]
 @a #0 = @b #0 = ~ [ @a @b rtrawcmp R ]
 @a q @b q = #0 = [ @a q @b q rtrawcmp R ]
 @a q #2 = [
  @a rtvalue !x @b rtvalue !y @x @y L [ @x | @y ] !n
  @a rtdata @b rtdata @n rtmemcmp !t @t [ @t R ] @x @y rtrawcmp R
 ]
 @a rtvalue #8000000000000000 ^ @b rtvalue #8000000000000000 ^ rtrawcmp
;

:rtadd
 !b !a @a q #2 = [
  @a rtvalue !x @b rtvalue !y @x #0 = [ @b R ] @y #0 = [ @a R ]
  @x @y + rtalloc !p @a rtdata @p @x rtcopy @b rtdata @p @x + @y rtcopy
  @p @x @y + rtstring R
 ]
 @a rtvalue @b rtvalue + rtint
;

:rtshow
 !p @p #0 = [ #6c6c756e G #1140 + v G #1140 + #4 rtstring R ]
 @p q #2 = [ @p R ] @p rtvalue !v
 @p q #6 = [
  @v [ #65757274 G #1148 + v G #1148 + #4 rtstring R ]
  #65736c6166 G #1150 + s G #1150 + #5 rtstring R
 ]
 #18 rtalloc #18 + !z @z !a @v #3f > !s @s [ #0 @v - !v ]
 (
  @a #1 - !a @v #a % #30 + @a c @v #a / !v @v
 )
 @s [ @a #1 - !a #2d @a c ] @a @z @a - rtstring
;

:rtparse
 !s @s rtdata !p @p @s rtvalue + !z @p @z = [ #0 R ]
 @p b #2d = !m @m @p b #2b = ~ [ @p #1 + !p ]
 #a !b @p #1 + @z L [
  @p b #30 = @p #1 + b #20 ~ #78 = & [ @p #2 + !p #10 !b ]
 ]
 @p @z = [ #0 R ] #0 !n
 (
  @p b !c @c #30 - !d
  @d #a L #0 = [ @c #20 ~ #61 - !d @d #6 L #0 = [ #0 R ] @d #a + !d ]
  @d @b L #0 = [ #0 R ] @n @b * @d + !n @p #1 + !p @p @z L
 )
 @m [ #0 @n - !n ] @n rtint
;

:rtstarts
 !p !s @s rtvalue @p rtvalue L [ #0 rtbool R ]
 @s rtdata @p rtdata @p rtvalue rtmemcmp #0 = rtbool
;

:rtindexof
 !p !s @s rtvalue !n @p rtvalue !m
 @n @m L [ #ffffffffffffffff rtint R ] @n @m - !z #0 !i
 (
  @s rtdata @i + @p rtdata @m rtmemcmp #0 = [ @i rtint R ]
  @i #1 + !i @z @i L #0 =
 )
 #ffffffffffffffff rtint
;

:rtnew #30 rtalloc !a @a s @a ;
:rtlist #3 rtnew ;
:rtrecord #4 rtnew ;
:rtmap #5 rtnew ;
:rtcapacity #18 + q ;
:rtstride q #3 = [ #8 | #10 ] ;

:rthash
 !k @k q #2 = [
  #cbf29ce484222325 !h @k rtdata !p @p @k rtvalue + !z
  (
   @p @z L [ @h @p b ^ #100000001b3 * !h @p #1 + !p #1 | #0 ]
  ) @h
 | @k rtvalue #9e3779b97f4a7c15 * ]
 D #20 > ^
;

:rtbucket
 !k !m @m rtcapacity #2 * #1 - !z @m #20 + q !t @k rthash !i
 (
  @i @z & #3 < @t + !p @p q !v
  @v #0 = [ @p R ]
  @m rtdata @v #1 - #4 < + q @k rtcmp #0 = [ @p R ]
  @i #1 + !i #1
 )
;

:rtrehash
 !m @m rtcapacity #4 < !n @m #20 + q !t
 #0 !i ( #0 @t @i + s @i #8 + !i @i @n L )
 #0 !i
 (
  @i @m rtvalue L [
   @i #1 + @m @m rtdata @i #4 < + q rtbucket s @i #1 + !i #1
  | #0 ]
 )
;

:rtreserve
 !n rtunique !a @a rtcapacity !k @k @n L #0 = [ R ]
 @k #2 * !k @k #4 L [ #4 !k ] @k @n L [ @n !k ]
 @a rtstride !s @k @s * rtalloc !p
 @a rtdata @p @a rtvalue @s * rtcopy
 @p @a #10 + s @k @a #18 + s
 @a q #5 = [ @k #4 < rtalloc @a #20 + s @a rtrehash ]
;

:rtextend
 !a @a rtvalue !n @a @n #1 + rtreserve @n #1 + @a #8 + s
 @a rtdata @n @a rtstride * +
;

:rtappend rtshare !v !a @v @a rtextend s @a ;
:rtinsert rtshare !v !k !a @a rtextend !p @k @p s @v @p #8 + s @a ;
:rtpush rtappend P #0 ;
:rtpop rtunique !a @a rtvalue !n @n #0 = [ #0 R ] @n #1 - !n @n @a #8 + s @a rtdata @n #3 < + q ;

:rtcheck
 !i !a @a #0 = [ #2 rtstop ]
 @i @a rtvalue L #0 = [ #1 rtstop ]
;

:rtindex
 rtvalue !i !a @a @i rtcheck
 @a q #2 = [ @a rtdata @i + b rtbyte | @a rtdata @i #3 < + q ]
;

:rtcharcode rtvalue !i !a @a @i rtcheck @a rtdata @i + b rtint ;
:rtindexref rtvalue !i q rtunique !a @a @i rtcheck @a rtdata @i #3 < + ;

:rtfieldptr
 !k !a @a #0 = [ #2 rtstop ]
 @a rtdata !p @p @a rtvalue #4 < + !z
 (
  @p @z = [ #2 rtstop ] @p q @k = [ @p #8 + R ] @p #10 + !p #1
 )
;

:rtfield rtfieldptr q ;
:rtfieldref !k q rtunique @k rtfieldptr ;

:rtfind
 !k !m @m rtvalue #0 = [ #0 R ] @m @k rtbucket q
;

:rtget
 !k !m @m @k rtfind !i @i #0 = [ #0 R ] @m rtdata @i #4 < + #8 - q
;

:rthas rtfind rtbool ;

:rtset
 !v !k !m @m @m rtvalue #1 + rtreserve @m @k rtbucket !p @p q !i
 @i [ @v rtshare @m rtdata @i #4 < + #8 - s |
  @m @k @v rtinsert P @m rtvalue @p s
 ] #0
;

:rtdelete
 !k rtunique !m @m @k rtfind !i @i #0 = [ #0 R ]
 @m rtdata @i #4 < + !p @p @p #10 - @m rtvalue @i - #4 < rtcopy
 @m rtvalue #1 - @m #8 + s @m rtrehash #0
;

:rtkeys
 !m rtlist !a @a @m rtvalue rtreserve #0 !i
 (
  @i @m rtvalue L [ @a @m rtdata @i #4 < + q rtappend P @i #1 + !i #1 | #0 ]
 ) @a
;

:rtclip
 !n rtvalue !i @i #3f > [ @i @n + !i @i #3f > [ #0 R ] ] @n @i L [ @n | @i ]
;

:rtslice
 !b !a !x @x rtvalue !n @a @n rtclip !i @b @n rtclip !j
 @j @i L [ #0 | @j @i - ] !k
 @x q #2 = [ @x rtdata @i + @k rtstring R ]
 rtlist !p @p @k rtreserve
 ( @i @j L [ @p @x rtdata @i #3 < + q rtappend P @i #1 + !i #1 | #0 ] ) @p
;

:rtjoin
 !s !a @a rtvalue !n @n #0 = [ #0 #0 rtstring R ]
 #0 !i @s rtvalue @n #1 - * !z
 (
  @a rtdata @i #3 < + q rtvalue @z + !z @i #1 + !i @i @n L
 )
 @z rtalloc !p @p !d #0 !i
 (
  @i [ @s rtdata @d @s rtvalue rtcopy @d @s rtvalue + !d ]
  @a rtdata @i #3 < + q !t @t rtdata @d @t rtvalue rtcopy @d @t rtvalue + !d
  @i #1 + !i @i @n L
 ) @p @z rtstring
;

:rtcstring
 !p @p !z ( @z b [ @z #1 + !z #1 | #0 ] ) @p @z @p - rtstring
;

:rtargs
 rtlist !a #1 !i
 ( @i A L [ @a V @i #3 < + q rtcstring rtappend P @i #1 + !i #1 | #0 ] ) @a
;

:rtpath
 !s @s rtvalue #1 + rtalloc !p @s rtdata @p @s rtvalue rtcopy @p
;

:rtclose #0 #0 #0 #0 #0 #6 S P ;

:rtread
 rtpath #0 #0 #0 #0 #0 #5 S !f @f #ffffffffffffffff = [ #0 R ]
 #4000 !z @z rtalloc !a #0 !n
 (
  @z @n = [
   @z #2 * !z @z rtalloc !b @a @b @n rtcopy @b !a
  ]
  @f @a @n + @z @n - #0 #0 #0 #3 S !w
  @w #ffffffffffffffff = [ @f rtclose #0 R ]
  @n @w + !n @w
 ) @f rtclose @a @n rtstring
;

:rtoutput
 !m !a rtpath !p
 @p #601 @m #0 #0 #0 #5 S !f @f #ffffffffffffffff = [ #1 rtstart ]
 @a rtvalue !n @a rtdata !d
 @m #1ed = [
  @n rtalloc !b #0 !i
  ( @i @n L [ @d @i #3 < + q rtvalue @b @i + c @i #1 + !i #1 | #0 ] )
  @b !d
 ]
 @f @d @n rtsend
 @m #1ed = [ @f @m #0 #0 #0 #0 #7c S #ffffffffffffffff = [ #1 rtstart ] ]
 @f rtclose #0
;

:rtwrite #1a4 rtoutput ;
:rtprogram #1ed rtoutput ;

:rtline
 !d !s @d @s rtdata @s rtvalue rtsend #a G #1160 + c @d G #1160 + #1 rtsend #0
;

:rtprint #1 rtline ;
:rterror #2 rtline ;

:rtpair rtvalue X rtvalue X ;
:rtsub rtpair - rtint ;
:rtmul rtpair * rtint ;
:rtand rtpair & rtint ;
:rtor rtpair ~ rtint ;
:rtxor rtpair ^ rtint ;
:rtshl rtpair < rtint ;
:rtshr
 rtpair !n !v @v #3f > [ @v #ffffffffffffffff ^ @n > #ffffffffffffffff ^ | @v @n > ] rtint
;
:rtneg #0 X rtvalue - rtint ;
:rtmag D #3f > [ #0 X - ] ;
:rtdiv
 rtpair !b !a @b #0 = [ #3 rtstop ]
 @a rtmag @b rtmag / @a @b ^ #3f > [ #0 X - ] rtint
;
:rtmod
 rtpair !b !a @b #0 = [ #3 rtstop ]
 @a rtmag @b rtmag % @a #3f > [ #0 X - ] rtint
;
:rteq rtcmp #0 = rtbool ;
:rtne rtcmp rtbool ;
:rtlt rtcmp #ffffffffffffffff = rtbool ;
:rtle rtcmp #1 = #0 = rtbool ;
:rtgt rtcmp #1 = rtbool ;
:rtge rtcmp #ffffffffffffffff = #0 = rtbool ;
:rtnot rtvalue #0 = rtbool ;
:rtexit rtvalue rtstart ;
