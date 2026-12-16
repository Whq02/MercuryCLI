:nfiles A #1 - ;
:descriptor #5 < G #50 + q + ;
:filename descriptor q ;

:loadfiles
 nfiles #0 = [ #3 fail ]
 nfiles #5 < alloc G #50 + s
 #0 !i #0 !m G #400000 + !a
 (
  @i descriptor !t
  V @i #1 + #3 < + q !p
  @p @t #18 + s @p G #58 + s
  @p !b @p !e #0 !d
  (
   @e b #2f = [ @e #1 + !b #0 !d ]
   @e b #2e = [ @e !d ]
   @e #1 + !e @e b
  )
  @d #0 = [ @e !d ]
  @b @d @b - intern @t s
  @p #0 #0 #0 #0 #0 #5 S !f
  @f #ffffffffffffffff = [ #4 fail ]
  @f @a image @a - #8 - intake !n
  @f #0 #0 #0 #0 #0 #6 S P
  @a @t #8 + s @a @n + @t #10 + s
  @m @n L [ @n !m ]
  @a @n + #8 + !a
  @i #1 + !i @i nfiles L
 )
 @m #1 + alloc G #60 + s
;

:cursor G #10 + q ;
:kind G #28 + q ;
:text G #30 + q ;
:len text #8 - q ;
:val G #38 + q ;
:nl G #40 + q ;
:lexkind G #28 + s ;
:lexend G #10 + s ;
:lextext intern G #30 + s ;

:letter
 !c @c #20 ~ #61 - #1a L @c #5f = ~ @c #24 = ~
;
:digit #30 - #a L ;
:nibble
 !c @c digit [ @c #30 - R ]
 @c #20 ~ #61 - !n @n #6 L [ @n #a + R ] #ff
;

:escaped
 !p @p b !c @p #1 + !p
 @c #6e = [ @p #a R ]
 @c #74 = [ @p #9 R ]
 @c #72 = [ @p #d R ]
 @c #30 = [ @p #0 R ]
 @c #78 = [
  @p b nibble !a @p #1 + b nibble !b
  @a @b ~ #10 L #0 = [ #5 fail ]
  @p #2 + @a #4 < @b ~ R
 ]
 @p @c
;

:quoted
 !q !p G #60 + q !a @a !d
 (
  @p limit L #0 = [ #6 fail ]
  @p b !c @p #1 + !p
  @c @q = [ @a @d @a - lextext #3 lexkind @p lexend R ]
  @q #60 = @c #24 = & @p b #7b = & [
   @a @d @a - lextext #5 lexkind @p #1 + lexend R
  ]
  @c #5c = [ @p escaped !c !p ]
  @c @d c @d #1 + !d #1
 )
;

:resume
 cursor source - G #20 + s #0 G #40 + s cursor #60 quoted
;

:number
 !p #a !b #0 !n
 @p b #30 = @p #1 + b #20 ~ #78 = & [ #10 !b @p #2 + !p ]
 (
  @p b #5f = [ @p #1 + !p #1 |
   @p b nibble !d @d @b L [
    @n @b * @d + !n @p #1 + !p #1
   | #0 ]
  ]
 )
 @n G #38 + s @p lexend #2 lexkind
;

:opsize
 !b !a
 @b #3d = [
  @a #21 = @a #3d = ~ @a #3c = ~ @a #3e = ~
  @a #2a = ~ @a #2b = ~ @a #2d = ~ [ #2 R ]
 ]
 @a @b = [
  @a #26 = @a #7c = ~ @a #2b = ~ @a #3c = ~ @a #3e = ~ [ #2 R ]
 ]
 #1
;

:next
 pos G #68 + s cursor !p #0 !l
 (
  @p limit L @p b #21 L & [
   @p b #a = [ #1 !l ] @p #1 + !p #1
  | #0 ]
 )
 @l G #40 + s @p source - G #20 + s
 #0 G #38 + s
 @p limit L #0 = [ @p #0 lextext #0 lexkind @p lexend R ]
 @p b !c
 @c letter [
  @p !e
  ( @e #1 + !e @e b letter @e b digit ~ )
  @p @e @p - lextext @e lexend #1 lexkind R
 ]
 @c digit [ @p #0 lextext @p number R ]
 @c #22 = @c #27 = ~ @c #60 = ~ [ @p #1 + @c quoted R ]
 @c @p #1 + b opsize !n
 @p @n lextext #4 lexkind
 @c #21 = @c #3d = ~ @n #2 = & @p #2 + b #3d = & [ #3 !n ]
 @p @n + lexend
;

:rewind source + lexend next ;

:usefile
 descriptor !t
 @t #8 + q G #48 + s @t #10 + q G #18 + s @t #18 + q G #58 + s
 #0 rewind
;
